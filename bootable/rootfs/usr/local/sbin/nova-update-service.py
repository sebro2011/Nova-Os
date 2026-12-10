#!/usr/bin/env python3
"""Fixed-action loopback bridge for the root-owned NOVA interface updater.

Never executes a browser-supplied command, path, URL, environment or arguments.
Not an OS-package manager or general administrative API.
"""
import json
import os
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ORIGIN = 'http://127.0.0.1:8080'


class Manager:
    def __init__(self):
        self.lock = threading.Lock()
        self.state = {'service': 'nova-update', 'apiVersion': 2, 'job': None}
        self.sequence = 0

    def status(self):
        with self.lock:
            return json.loads(json.dumps(self.state))

    def start(self, action, expected=None):
        with self.lock:
            previous = self.state['job']
            if previous and previous['state'] == 'running':
                raise ValueError('An update operation is already running. Wait for it to finish.')
            if action == 'apply':
                if (not previous or previous['action'] != 'check' or previous['state'] != 'succeeded'
                        or time.time() - previous['finishedAt'] > 1800
                        or not previous['result'].get('updateAvailable')
                        or not previous['result'].get('signatureVerified')
                        or expected != previous['result'].get('latest')):
                    raise ValueError('Check for updates again before installing this version.')
            self.sequence += 1
            self.state['job'] = {'id': self.sequence, 'action': action, 'state': 'running',
                                 'result': None, 'error': None, 'finishedAt': None}
            threading.Thread(target=self.work, args=(action, expected), daemon=True).start()

    def execute(self, action, expected):
        command = ['/usr/bin/python3', '-I', '/usr/local/sbin/nova-update', '--' + action]
        if action == 'apply':
            command.append(expected)
        # Script emits only small JSON results. Bound response reads and use a
        # private output file rather than unbounded in-memory pipe capture.
        with tempfile.TemporaryFile() as output:
            proc = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=output,
                                  stderr=output, timeout=600, cwd='/',
                                  env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8'})
            output.seek(0)
            raw = output.read(65537)
        if len(raw) > 65536:
            raise ValueError('Updater returned too much output. Inspect the service journal.')
        try:
            result = json.loads(raw)
        except (ValueError, UnicodeError) as exc:
            raise ValueError('Updater did not return valid JSON. Inspect the service journal.') from exc
        if not isinstance(result, dict):
            raise ValueError('Invalid updater result.')
        if proc.returncode or result.get('error'):
            raise ValueError(str(result.get('error') or 'Updater failed. Inspect the service journal.'))
        if action == 'check' and not (isinstance(result.get('latest'), str)
                and isinstance(result.get('current'), str)
                and type(result.get('bundleAvailable')) is bool and type(result.get('updateAvailable')) is bool
                and type(result.get('signatureVerified')) is bool
                and (not result['bundleAvailable'] or result['signatureVerified'])
                and (not result['updateAvailable'] or result['bundleAvailable'])):
            raise ValueError('Invalid update check result.')
        if action == 'apply' and result.get('ok') is not True:
            raise ValueError('Updater did not confirm installation.')
        return result

    def work(self, action, expected):
        try:
            result = self.execute(action, expected)
            error = None
        except subprocess.TimeoutExpired:
            result, error = None, 'Updater timed out. Inspect the version and service journal before retrying; changes may have started.'
        except Exception as exc:
            result, error = None, str(exc)[:2000]
        with self.lock:
            self.state['job'].update(state='failed' if error else 'succeeded',
                                     result=result, error=error, finishedAt=time.time())


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def send(self, code, value):
        body = json.dumps(value).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def allowed(self, write=False):
        return (self.headers.get('Host') in ('127.0.0.1:8080', '127.0.0.1:8084')
                and self.headers.get('X-Nova-Update') == '1'
                and self.headers.get('Origin', '' if write else ORIGIN) == ORIGIN
                and self.headers.get('Sec-Fetch-Site', 'same-origin') in ('same-origin', 'none'))

    def do_GET(self):
        if not self.allowed():
            self.send(403, {'error': 'Local same-origin update access required.'})
        elif self.path != '/status':
            self.send(404, {'error': 'Not found.'})
        else:
            self.send(200, self.server.manager.status())

    def do_POST(self):
        if not self.allowed(True):
            self.send(403, {'error': 'Local same-origin update access required.'})
            return
        if self.path != '/actions':
            self.send(404, {'error': 'Not found.'})
            return
        try:
            self.connection.settimeout(5)
            length = int(self.headers.get('Content-Length', '0'))
            if (not 0 < length <= 512 or self.headers.get('Transfer-Encoding')
                    or self.headers.get('Content-Type') != 'application/json'):
                raise ValueError('A small JSON body is required.')
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict) or payload.get('action') not in ('check', 'apply'):
                raise ValueError('Unsupported update action.')
            if payload['action'] == 'check':
                if set(payload) != {'action'}:
                    raise ValueError('Unexpected fields.')
            elif (set(payload) != {'action', 'expected'} or not isinstance(payload['expected'], str)
                    or not 0 < len(payload['expected']) <= 100):
                raise ValueError('An explicitly checked version is required.')
            self.server.manager.start(payload['action'], payload.get('expected'))
            self.send(202, self.server.manager.status())
        except (ValueError, OSError) as exc:
            self.send(409, {'error': str(exc)})


def make_server(address=('127.0.0.1', 8084), manager=None):
    server = ThreadingHTTPServer(address, Handler)
    server.manager = manager or Manager()
    return server


if __name__ == '__main__':
    if os.geteuid() != 0:
        raise SystemExit('The update bridge must be started by systemd as root.')
    make_server().serve_forever()
