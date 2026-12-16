"""Host-side tests; these do not replace a real VM boot."""
import importlib.util
import json
from pathlib import Path
import socket
import tempfile
import threading
import unittest
from unittest.mock import patch, call

SPEC = importlib.util.spec_from_file_location(
    'boot_smoke', Path(__file__).resolve().parents[2] / 'tools/boot-test-iso.py')
SMOKE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SMOKE)


class DesktopEvidenceTests(unittest.TestCase):
    def test_kde_desktop_positive(self):
        self.assertTrue(SMOKE.desktop_visible('Application Launcher\nHome\nTrash'))
        self.assertTrue(SMOKE.desktop_visible('Plasma Home Trash'))
        # Small VGA captures may OCR the desktop panel icons as symbols, but
        # still read its clock and date reliably.
        self.assertTrue(SMOKE.desktop_visible('10:09 16 Dec 2026'))

    @patch.object(SMOKE.subprocess, 'run')
    def test_ocr_checks_multiple_layouts_to_tolerate_layout_false_negatives(self, run):
        run.side_effect = [
            type('Completed', (), {'stdout': 'NOVA OS splash'})(),
            type('Completed', (), {'stdout': 'Application Launcher Home Trash'})(),
        ]
        text = SMOKE.read_desktop_ocr(Path('desktop.png'))
        self.assertTrue(SMOKE.desktop_visible(text))
        self.assertEqual([item.args[0][-1] for item in run.call_args_list], ['11', '6'])

    def test_splash_grub_and_partial_desktop_rejected(self):
        for text in ('', 'NOVA OS Live', 'NOVA Initializing', 'Application Launcher',
                     'NOVA Desktop Files', 'Desktop Files Terminal', 'Home Trash', 'Plasma Desktop'):
            with self.subTest(text=text):
                self.assertFalse(SMOKE.desktop_visible(text))

    def test_qmp_events_are_not_command_replies(self):
        errors = []
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'qmp.sock'
            server = socket.socket(socket.AF_UNIX)
            server.bind(str(path))
            server.listen(1)

            def respond():
                try:
                    connection, _ = server.accept()
                    with connection, connection.makefile('rwb') as stream:
                        stream.write(b'{"QMP": {}}\n')
                        stream.flush()
                        self.assertEqual(json.loads(stream.readline())['execute'], 'qmp_capabilities')
                        stream.write(b'{"return": {}}\n')
                        stream.flush()
                        self.assertEqual(json.loads(stream.readline())['execute'], 'query-status')
                        stream.write(b'{"event": "RESUME"}\n{"return": {"running": true}}\n')
                        stream.flush()
                except Exception as error:
                    errors.append(error)

            thread = threading.Thread(target=respond, daemon=True)
            thread.start()
            client = SMOKE.QMP(path)
            try:
                self.assertEqual(client.execute('query-status'), {'running': True})
            finally:
                client.close()
                thread.join(timeout=5)
                server.close()
            self.assertFalse(thread.is_alive())
            self.assertEqual(errors, [])


if __name__ == '__main__':
    unittest.main()
