"""OAuth Entra en mémoire, puis lancement d'une commande de recette Fabric."""

import argparse
import base64
import hashlib
import http.server
import json
import os
import secrets
import subprocess
import threading
import urllib.parse
import urllib.request
import webbrowser

SCOPE = 'https://database.windows.net/user_impersonation offline_access'


def oauth(command):
    client = os.environ.get('ATLAS_FABRIC_CLIENT_ID')
    tenant = os.environ.get('ATLAS_FABRIC_TENANT_ID')
    if not client or not tenant or not command:
        raise SystemExit('ATLAS_FABRIC_CLIENT_ID, ATLAS_FABRIC_TENANT_ID et une commande sont requis.')
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
    state = secrets.token_urlsafe(24)
    result = {}
    done = threading.Event()

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            args = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if args.get('state', [None])[0] == state:
                result.update({k: v[0] for k, v in args.items()})
                done.set()
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'Connexion recue. Vous pouvez fermer cet onglet.')

        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(('127.0.0.1', 0), Handler)
    server.timeout = 1
    port = server.server_address[1]
    redirect = f'http://localhost:{port}'
    endpoint = f'https://login.microsoftonline.com/{urllib.parse.quote(tenant, safe="")}/oauth2/v2.0'
    params = {'client_id': client, 'response_type': 'code', 'redirect_uri': redirect,
              'scope': SCOPE, 'state': state, 'code_challenge': challenge,
              'code_challenge_method': 'S256'}
    print('Ouverture du navigateur pour la connexion Microsoft…', flush=True)
    webbrowser.open(endpoint + '/authorize?' + urllib.parse.urlencode(params))
    try:
        import time
        deadline = time.monotonic() + 300
        while not done.is_set() and time.monotonic() < deadline:
            server.handle_request()
    finally:
        server.server_close()
    if 'code' not in result:
        raise SystemExit('La connexion Microsoft a échoué ou expiré.')
    data = urllib.parse.urlencode({'client_id': client, 'grant_type': 'authorization_code',
                                   'code': result['code'], 'redirect_uri': redirect,
                                   'code_verifier': verifier, 'scope': SCOPE}).encode()
    try:
        with urllib.request.urlopen(urllib.request.Request(endpoint + '/token', data=data), timeout=30) as reply:
            token = json.load(reply)['access_token']
    except Exception:  # noqa: BLE001 — ne jamais afficher la réponse contenant des secrets
        raise SystemExit('Échec de récupération du jeton Microsoft.') from None
    env = os.environ.copy()
    env['ATLAS_FABRIC_TOKEN'] = token
    return subprocess.call(command, env=env)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['oauth'])
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    raise SystemExit(oauth(command))


if __name__ == '__main__':
    main()
