"""Faux Entra local : autorisation PKCE, échange et rotation du jeton."""
import base64
import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlparse


class FakeEntra:
    def __init__(self):
        self.challenges = {}
        self.requests = []
        self.error = None
        self.refresh_tokens = set()
        parent = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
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
                assert urlparse(self.path).path.endswith('/oauth2/v2.0/token')
                form = {k: v[0] for k, v in parse_qs(self.rfile.read(int(self.headers['Content-Length'])).decode()).items()}
                parent.requests.append(form)
                valid = 'client_secret' not in form
                if form.get('grant_type') == 'authorization_code':
                    digest = hashlib.sha256(form.get('code_verifier', '').encode()).digest()
                    valid &= parent.challenges.pop(form.get('code'), None) == base64.urlsafe_b64encode(digest).decode().rstrip('=')
                else:
                    valid &= form.get('grant_type') == 'refresh_token' and form.get('refresh_token') in parent.refresh_tokens
                parent.refresh_tokens.add('refresh-fake')
                body = json.dumps({'access_token': 'access-fake', 'refresh_token': 'refresh-fake', 'expires_in': 3600} if valid else {'error': 'invalid_grant'}).encode()
                self.send_response(200 if valid else 400)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f'http://127.0.0.1:{self.server.server_port}'

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
