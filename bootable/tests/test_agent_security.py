"""Disposable loopback tests; never start the production agent or edit Home."""
import importlib.util
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / 'rootfs/usr/local/sbin/nova-agent.py'
spec = importlib.util.spec_from_file_location('agent_security_test', path)
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)


class AgentSecurityTests(unittest.TestCase):
    def setUp(self):
        self.server = agent.make_server(('127.0.0.1', 0))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.headers = {'Host': '127.0.0.1:8080', 'Origin': agent.ORIGIN,
                        'X-Nova-Agent': '1', 'Content-Type': 'application/json'}

    def request(self, path, body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request('http://127.0.0.1:' + str(self.server.server_port) + path,
                                         data=data, headers={**self.headers, **(headers or {})})
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as error:
            return error.code, json.load(error)

    def token(self):
        return self.request('/session', {})[1]['token']

    def test_exact_host_origin_header_and_fetch_site(self):
        for change in [{'Host': 'evil.example'}, {'Host': 'localhost:8080'}, {'Origin': 'null'},
                       {'Origin': 'https://evil.example'}, {'Sec-Fetch-Site': 'cross-site'}, {'X-Nova-Agent': ''}]:
            self.assertEqual(self.request('/session', {}, change)[0], 403)
            self.assertEqual(self.request('/health', headers=change)[0], 403)
        self.assertEqual(self.request('/session', {}, {'Origin': ''})[0], 403)
        self.assertEqual(self.request('/health')[1]['apiVersion'], 2)

    def test_execution_requires_expiring_token_and_never_accepts_command_extras(self):
        with patch.object(agent, 'run_command', return_value={'stdout': 'ok', 'stderr': '', 'code': 0}) as run:
            self.assertEqual(self.request('/exec', {'command': 'id'})[0], 401)
            token = self.token()
            headers = {'Authorization': 'Bearer ' + token}
            self.assertEqual(self.request('/exec', {'command': 'id'}, headers)[1]['stdout'], 'ok')
            run.assert_called_once_with('id')
            for body in [[], {'command': 'id', 'cwd': '/'}, {'command': ''}, {'command': 'x\0'}, {'command': 'é' * 5000}]:
                self.assertEqual(self.request('/exec', body, headers)[0], 400)
            self.server.sessions.tokens[token] = time.monotonic() - 1
            self.assertEqual(self.request('/exec', {'command': 'id'}, headers)[0], 401)
            self.assertEqual(run.call_count, 1)

    def test_forms_and_parallel_execution_are_rejected(self):
        token = self.token()
        headers = {'Authorization': 'Bearer ' + token}
        self.assertEqual(self.request('/exec', {'command': 'id'}, {**headers, 'Content-Type': 'text/plain'})[0], 400)
        self.server.command_lock.acquire()
        try:
            self.assertEqual(self.request('/exec', {'command': 'id'}, headers)[0], 409)
        finally:
            self.server.command_lock.release()

    def test_session_store_is_bounded_and_does_not_reuse_tokens(self):
        tokens = [self.token() for _ in range(20)]
        self.assertEqual(len(set(tokens)), 20)
        self.assertEqual(len(self.server.sessions.tokens), 16)
        self.assertFalse(self.server.sessions.valid(tokens[0]))


class CommandRunnerTests(unittest.TestCase):
    def test_real_stdout_stderr_and_exit_status(self):
        with tempfile.TemporaryDirectory() as directory:
            result = agent.run_command("printf hello; printf problem >&2; exit 7", directory)
        self.assertEqual(result, {'stdout': 'hello', 'stderr': 'problem', 'code': 7})

    def test_output_is_bounded_during_capture(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(agent, 'MAX_OUT', 1024):
            result = agent.run_command("head -c 100000 /dev/zero; head -c 100000 /dev/zero >&2", directory)
        self.assertEqual(len(result['stdout']), 1024)
        self.assertIn('output truncated', result['stderr'])
        self.assertLess(len(result['stderr']), 1100)

    def test_timeout_reaps_descendants_and_does_not_leave_a_writer(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / 'should-not-exist'
            result = agent.run_command(f"(sleep .4; touch '{marker}') & wait", directory, timeout=.05)
            self.assertEqual(result['code'], 124)
            time.sleep(.5)
            self.assertFalse(marker.exists())


if __name__ == '__main__':
    unittest.main()
