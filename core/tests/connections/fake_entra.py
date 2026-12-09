"""Faux Entra local : autorisation PKCE, échange et rotation du jeton.

Lancé seul (`python fake_entra.py <port>`), il sert les parcours Playwright : `GET /health`,
et `POST /__test__/configure` pilote le faux : `error` (message AADSTS rendu par l'autorisation),
`expires_in` (durée du jeton délivré) et `refuse_refresh` ; {} rend le comportement par défaut.
"""
import base64
import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlparse


class FakeEntra:
    def __init__(self, port=0):
        self.challenges = {}
        self.requests = []
        self.error = None
        self.expires_in = 3600
        self.refuse_refresh = False
        self.refresh_tokens = set()
        parent = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, data):
                body = json.dumps(data).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                if self.path == '/health':
                    return self.reply(200, {'status': 'ok'})
                query = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
                assert self.path.startswith('/') and urlparse(self.path).path.endswith('/oauth2/v2.0/authorize')
                assert query['code_challenge_method'] == 'S256'
                assert query['scope'] == 'https://database.windows.net/user_impersonation offline_access'
                assert query['prompt'] == 'select_account'
                parent.challenges['code'] = query['code_challenge']
                result = {'state': query['state']}
                result.update({'error': 'access_denied', 'error_description': parent.error}
                              if parent.error else {'code': 'code'})
                self.send_response(302)
                self.send_header('Location', query['redirect_uri'] + '?' + urlencode(result))
                self.end_headers()

            def do_POST(self):
                if self.path == '/__test__/configure':
                    # Pilotage du faux uniquement, jamais monté dans le serveur Atlas.
                    raw = self.rfile.read(int(self.headers.get('Content-Length', '0')))
                    wanted = json.loads(raw or b'{}')
                    parent.error = wanted.get('error')
                    parent.expires_in = int(wanted.get('expires_in', 3600))
                    parent.refuse_refresh = bool(wanted.get('refuse_refresh', False))
                    return self.reply(200, {'configured': True})
                assert urlparse(self.path).path.endswith('/oauth2/v2.0/token')
                form = {k: v[0] for k, v in parse_qs(self.rfile.read(int(self.headers['Content-Length'])).decode()).items()}
                parent.requests.append(form)
                valid = 'client_secret' not in form
                if form.get('grant_type') == 'authorization_code':
                    digest = hashlib.sha256(form.get('code_verifier', '').encode()).digest()
                    valid &= parent.challenges.pop(form.get('code'), None) == base64.urlsafe_b64encode(digest).decode().rstrip('=')
                else:
                    valid &= (form.get('grant_type') == 'refresh_token' and not parent.refuse_refresh
                              and form.get('refresh_token') in parent.refresh_tokens)
                parent.refresh_tokens.add('refresh-fake')
                body = json.dumps({'access_token': 'access-fake', 'refresh_token': 'refresh-fake', 'expires_in': parent.expires_in} if valid else {'error': 'invalid_grant'}).encode()
                self.send_response(200 if valid else 400)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f'http://127.0.0.1:{self.server.server_port}'

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()


if __name__ == '__main__':
    import sys

    fake = FakeEntra(int(sys.argv[1]) if len(sys.argv) > 1 else 0)
    print(fake.url, flush=True)
    fake.thread.join()
