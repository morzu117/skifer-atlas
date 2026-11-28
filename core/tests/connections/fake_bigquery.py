"""Faux service BigQuery local, avec jobs et pagination en mémoire, et les pages OAuth de
Google (`/o/oauth2/v2/auth`, `/token`, `/revoke`) sur le même hôte. Il n'écoute que sur
127.0.0.1, sur un port libre.

    uv run --project core python core/tests/connections/fake_bigquery.py 8789

le lance seul sur un port donné, pour les tests de bout en bout de l'écran Mes connexions
(plan 0037). Le secret du client attendu y est `secret-client` ; les jetons délivrés sont
`access-<n>` et `refresh-<n>`."""

import base64
import hashlib
import itertools
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlparse

import sqlglot


class State:
    def __init__(self):
        self.token = "secret-bq"
        self.client_secret = "secret-client"
        self.valid = {self.token}
        self.refresh_tokens = set()
        self.challenges = {}
        self.refuse_refresh = False
        self.refuse_authorize = False
        self.revoked = []
        self.token_requests = []
        self.expires_in = 3600
        self.jobs = {}
        self.canceled = []
        self.calls = []
        self.counter = itertools.count(1)
        self.hold = False
        self.status = 200
        self.errors = None
        self.fields = [{"name": "ok", "type": "INTEGER"}]
        self.rows = [["1"]]
        self.page_size = 1
        self.location = "europe-west1"
        self.database = None
        self.lock = threading.Lock()
        self.seen_sql = []
        self.datasets = {}
        self.fail_create = False
        self.fail_dataset_insert = False
        self.polls_before_complete = 0
        self.poll_errors = None

    def issue(self):
        number = next(self.counter)
        access, refresh = f"access-{number}", f"refresh-{number}"
        self.valid.add(access)
        self.refresh_tokens.add(refresh)
        return {"access_token": access, "refresh_token": refresh, "expires_in": self.expires_in}


def _handler(state):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def send(self, status, data):
            raw = b"" if status == 204 else json.dumps(data).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def handle_call(self):
            url = urlparse(self.path)
            params = parse_qs(url.query)
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            if url.path == "/health":
                return self.send(200, {"status": "ok"})
            if url.path == "/__test__/configure":
                # Pilotage du faux uniquement, jamais monté dans le serveur Atlas.
                form = json.loads(raw or b"{}")
                state.refuse_authorize = bool(form.get("refuse_authorize", False))
                state.refuse_refresh = bool(form.get("refuse_refresh", False))
                state.expires_in = int(form.get("expires_in", 3600))
                return self.send(200, {"configured": True})
            if url.path == "/o/oauth2/v2/auth":
                query = {k: v[0] for k, v in params.items()}
                assert query["code_challenge_method"] == "S256"
                assert query["scope"] == "https://www.googleapis.com/auth/bigquery"
                assert query["access_type"] == "offline" and query["prompt"] == "consent"
                code = f"code-{next(state.counter)}"
                state.challenges[code] = query["code_challenge"]
                result = {"state": query["state"]}
                result.update({"error": "access_denied"} if state.refuse_authorize else {"code": code})
                self.send_response(302)
                self.send_header("Location", query["redirect_uri"] + "?" + urlencode(result))
                self.end_headers()
                return
            if url.path in ("/token", "/revoke"):
                form = {k: v[0] for k, v in parse_qs(raw.decode()).items()}
                if url.path == "/revoke":
                    state.revoked.append(form["token"])
                    state.valid.discard(form["token"])
                    state.refresh_tokens.discard(form["token"])
                    return self.send(200, {})
                state.token_requests.append(form)
                if form.get("client_secret") != state.client_secret:
                    return self.send(401, {"error": "invalid_client"})
                if form.get("grant_type") == "authorization_code":
                    digest = hashlib.sha256(form["code_verifier"].encode()).digest()
                    challenge = base64.urlsafe_b64encode(digest).decode().rstrip("=")
                    if state.challenges.pop(form["code"], None) != challenge:
                        return self.send(400, {"error": "invalid_grant"})
                elif state.refuse_refresh or form.get("refresh_token") not in state.refresh_tokens:
                    return self.send(400, {"error": "invalid_grant"})
                else:
                    state.refresh_tokens.discard(form["refresh_token"])
                return self.send(200, state.issue())
            body = json.loads(raw or b"{}")
            state.calls.append((self.command, url.path, params, body))
            if (self.headers.get("Authorization") or "").removeprefix("Bearer ") not in state.valid:
                return self.send(401, {"error": {"message": "jeton refusé"}})
            if state.status != 200:
                return self.send(state.status, {"error": {"message": f"erreur {state.token}"}})
            parts = url.path.split("/")
            if "datasets" in parts:
                index = parts.index("datasets")
                dataset = parts[index + 1] if len(parts) > index + 1 else None
                if dataset is None and self.command == "POST":
                    if state.fail_dataset_insert:
                        return self.send(500, {"error": "insertion interrompue"})
                    dataset = body["datasetReference"]["datasetId"]
                    if dataset in state.datasets:
                        return self.send(409, {"error": "jeu existant"})
                    state.datasets[dataset] = {"labels": body.get("labels", {}), "tables": {}}
                    return self.send(200, body)
                found = state.datasets.get(dataset)
                if found is None:
                    return self.send(404, {"error": "jeu absent"})
                if len(parts) > index + 2 and parts[index + 2] == "tables":
                    name = parts[index + 3]
                    table = found["tables"].get(name)
                    if table is None:
                        return self.send(404, {"error": "table absente"})
                    if self.command == "DELETE":
                        del found["tables"][name]
                        return self.send(204, None)
                    return self.send(200, table)
                if self.command == "DELETE":
                    if found["tables"]:
                        return self.send(400, {"error": "jeu non vide"})
                    del state.datasets[dataset]
                    return self.send(204, None)
                return self.send(200, {"labels": found["labels"]})
            if self.command == "POST" and body.get("query", "").startswith("CREATE TABLE "):
                if state.fail_create:
                    return self.send(200, {"errors": [{"message": f"échec {state.token}"}]})
                match = re.match(r"CREATE TABLE `[^.]+\.([^.]+)\.([^`]+)` OPTIONS\(description='([^']+)'\) AS ", body["query"])
                if not match:
                    return self.send(400, {"error": "DDL invalide"})
                dataset, name, marker = match.groups()
                found = state.datasets.get(dataset)
                if found is None:
                    return self.send(404, {"error": "jeu absent"})
                if name in found["tables"]:
                    return self.send(409, {"error": "table existante"})
                found["tables"][name] = {"description": marker}
            if url.path.endswith("/cancel"):
                state.canceled.append(url.path.split("/")[-2])
                return self.send(200, {})
            if self.command == "POST":
                job = str(next(state.counter))
                fields, rows = state.fields, state.rows
                if state.database is not None:
                    sql = body["query"]
                    state.seen_sql.append(sql)
                    with state.lock:
                        cursor = state.database.execute(sqlglot.transpile(sql, read="bigquery", write="duckdb")[0])
                        description, values = cursor.description, cursor.fetchall()

                    def field_type(kind):
                        name = str(kind).upper()
                        if "DECIMAL" in name:
                            return "NUMERIC"
                        return {"BIGINT": "INTEGER", "INTEGER": "INTEGER", "DOUBLE": "FLOAT",
                                "BOOLEAN": "BOOLEAN", "VARCHAR": "STRING", "DATE": "DATE"}.get(name, "STRING")
                    fields = [{"name": col[0], "type": field_type(col[1])} for col in description]
                    rows = [[None if v is None else str(v).lower() if isinstance(v, bool) else str(v)
                             for v in row] for row in values]
                state.jobs[job] = (fields, rows)
            else:
                job = url.path.split("/")[-1]
                fields, rows = state.jobs[job]
            ref = {"projectId": "projet-test", "jobId": job, "location": state.location}
            pending = state.hold or (self.command == "POST" and state.polls_before_complete > 0)
            if self.command == "GET" and state.polls_before_complete:
                state.polls_before_complete -= 1
                pending = state.polls_before_complete > 0
            result = {"jobReference": ref, "jobComplete": not pending}
            if self.command == "GET" and state.poll_errors:
                result["errors"] = state.poll_errors
            if state.errors:
                result["errors"] = state.errors
            if not pending:
                offset = int(params.get("pageToken", ["0"])[0])
                data = rows[offset:offset + state.page_size]
                result.update(schema={"fields": fields}, totalRows=str(len(rows)),
                              rows=[{"f": [{"v": v} for v in row]} for row in data])
                if offset + state.page_size < len(rows):
                    result["pageToken"] = str(offset + state.page_size)
            self.send(200, result)

        do_GET = handle_call
        do_POST = handle_call
        do_DELETE = handle_call

    return Handler


class FakeBigQuery:
    def __init__(self, port=0):
        self.state = State()
        self.server = ThreadingHTTPServer(("127.0.0.1", port), _handler(self.state))
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()


if __name__ == "__main__":
    import sys

    fake = FakeBigQuery(int(sys.argv[1]) if len(sys.argv) > 1 else 0)
    print(fake.url, flush=True)
    fake.thread.join()
