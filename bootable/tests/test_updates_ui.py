"""Drive real Qt signals with short local commands, without refreshing the host."""
from importlib.machinery import SourceFileLoader
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

os.environ.setdefault('QT_QPA_PLATFORM', 'offscreen')
try:
    from PyQt5.QtCore import QProcess, QSettings
    from PyQt5.QtWidgets import QApplication
except ImportError:
    QApplication = None


@unittest.skipUnless(QApplication, 'requires the desktop python3-pyqt5 package')
class UpdateWindowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])
        script = Path(__file__).resolve().parents[1] / 'rootfs/usr/local/bin/nova-welcome'
        loader = SourceFileLoader('nova_welcome', str(script))
        cls.welcome = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
        loader.exec_module(cls.welcome)

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        settings = QSettings(str(Path(directory.name) / 'test.ini'), QSettings.IniFormat)
        self.dialog = self.welcome.Updates(settings)
        self.addCleanup(self.dialog.reject)
        self.commands = []
        start = self.dialog.process.start

        def fake_start(command, arguments):
            self.commands.append((command, arguments))
            start(sys.executable, ['-c', self.responses.pop(0)])

        self.dialog.process.start = fake_start

    def run_check(self, *responses):
        self.responses = list(responses)
        self.dialog.check()
        self.assertFalse(self.dialog.retry.isEnabled())
        self.dialog.check()
        deadline = time.monotonic() + 8
        while self.dialog.phase in ('refresh', 'read') and time.monotonic() < deadline:
            self.app.processEvents()
            time.sleep(.01)
        self.assertTrue(self.dialog.retry.isEnabled())
        self.assertFalse(self.dialog.timeout.isActive())

    def test_refresh_then_review_and_translate(self):
        self.run_check("print('refresh progress')",
                       """print('[{"name":"test","version":"3","security":true}]')""")
        self.assertEqual(self.commands, [
            ('/usr/bin/pkcon', ['--plain', 'refresh', 'force']),
            ('/usr/bin/python3', ['/usr/local/lib/nova/update_catalog.py'])])
        self.assertEqual(self.dialog.phase, 'ready')
        self.assertEqual(self.dialog.listing.topLevelItem(0).text(2), 'Security')
        self.dialog.translate()
        self.assertEqual(self.dialog.listing.topLevelItem(0).text(2), 'ආරක්ෂක')
        with patch.object(QProcess, 'startDetached', return_value=True) as launch:
            self.dialog.open_discover()
            launch.assert_called_once_with('/usr/bin/plasma-discover', ['--mode', 'update'])

    def test_failed_refresh_invalid_catalog_and_successful_retry(self):
        self.run_check('raise SystemExit(7)')
        self.assertEqual(self.dialog.phase, 'error')
        self.assertEqual(len(self.commands), 1)
        for bad in ('', 'null', '[{}]'):
            self.run_check('pass', f'print({bad!r})')
            self.assertEqual(self.dialog.phase, 'error')
        self.run_check('pass', "print('[]')")
        self.assertEqual(self.dialog.phase, 'ready')
        self.assertIn('No newer', self.dialog.summary.text())

    def test_timeout_and_close_stop_the_checker(self):
        self.responses = ['import time; time.sleep(30)'] * 2
        self.dialog.check()
        self.dialog.timed_out()
        self.dialog.process.waitForFinished(2000)
        self.assertEqual(self.dialog.phase, 'error')
        self.dialog.check()
        self.dialog.reject()
        self.assertEqual(self.dialog.process.state(), QProcess.NotRunning)
        self.assertFalse(self.dialog.timeout.isActive())
