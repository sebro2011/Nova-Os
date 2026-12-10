"""No Flatpak, downloads, ISO builds, or graphical session required."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('nova_native_updates', ROOT / 'bootable/rootfs/usr/local/sbin/nova-native-apps.py')
native = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(native)
APP = 'org.videolan.VLC'
OTHER = 'org.gimp.GIMP'
REF = f'app/{APP}/x86_64/stable'
OTHER_REF = f'app/{OTHER}/x86_64/stable'
CATALOG = ROOT / 'bootable/rootfs/usr/share/nova/native-apps.json'


class UpdatesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'nova/updates.json'
        self.manager = native.NativeApps(CATALOG, self.path)
        self.manager.started_at = 100
        self.manager.job = {'id': 'one', 'action': 'check-updates', 'appId': 'catalog', 'state': 'running',
                            'source': 'manual', 'output': '', 'error': None}

    def test_off_by_default_and_status_does_not_contact_remotes(self):
        self.assertEqual(self.manager.settings['mode'], 'off')
        self.manager.start = Mock()
        self.manager.scheduled_tick(now=100000)
        self.manager.start.assert_not_called()
        self.manager.installed = Mock(return_value={})
        self.manager.command = Mock()
        with patch.object(native.shutil, 'which', return_value='/usr/bin/flatpak'):
            status = self.manager.status()
        self.assertEqual(status['updatePolicy']['mode'], 'off')
        self.assertIn('flatpak-updates-v1', status['capabilities'])
        self.assertIsNone(status['updates']['checkedAt'])
        self.manager.command.assert_not_called()
        self.assertFalse(self.path.exists())

    def test_policy_persisted_atomically_with_private_permissions(self):
        policy = self.manager.set_policy('update')
        self.assertEqual(policy['mode'], 'update')
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        reloaded = native.NativeApps(CATALOG, self.path)
        self.assertEqual(reloaded.settings['mode'], 'update')
        self.assertEqual(list(self.path.parent.iterdir()), [self.path])
        self.manager.set_policy('off')
        self.assertEqual(native.NativeApps(CATALOG, self.path).settings['mode'], 'off')
        for value in ['always', True, [], None]:
            with self.assertRaises(ValueError):
                self.manager.set_policy(value)

    def test_corrupt_preferences_fail_closed_and_can_be_repaired(self):
        self.path.parent.mkdir()
        for saved in ['broken', '[]', '{"mode":"update","lastAttemptAt":true}', '{"mode":"update","lastAttemptAt":NaN}']:
            self.path.write_text(saved)
            manager = native.NativeApps(CATALOG, self.path)
            self.assertEqual(manager.settings['mode'], 'off')
            self.assertIsNotNone(manager.settings_error)
        manager.set_policy('check')
        self.assertIsNone(manager.settings_error)

    def test_storage_failure_preserves_policy_and_starts_no_worker(self):
        with patch.object(self.manager, 'save_settings_locked', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                self.manager.set_policy('update')
            self.assertEqual(self.manager.settings['mode'], 'off')
            self.manager.job = None
            with patch.object(native.threading, 'Thread') as worker:
                with self.assertRaises(OSError):
                    self.manager.start('check-updates', 'catalog')
                worker.assert_not_called()
                self.assertIsNone(self.manager.job)

    def test_failed_opt_out_save_pauses_automatic_transactions_in_this_session(self):
        self.manager.set_policy('update')
        self.manager.job['source'] = 'automatic'
        with patch.object(self.manager, 'save_settings_locked', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                self.manager.set_policy('off')
        self.assertIsNotNone(self.manager.settings_error)
        with patch.object(native.subprocess, 'Popen') as process:
            with self.assertRaises(RuntimeError):
                self.manager.command(['update', '--user', REF])
            process.assert_not_called()
        self.manager.set_policy('off')
        self.assertIsNone(self.manager.settings_error)

    def test_exact_installed_refs_exclude_foreign_remote_and_non_catalog_apps(self):
        data = f'{APP}\tflathub\tstable\tx86_64\n{OTHER}\tforeign\tstable\tx86_64\norg.other.App\tflathub\tstable\tx86_64\n'
        with patch.object(native.subprocess, 'run', return_value=Mock(stdout=data)) as run:
            self.assertEqual(self.manager.installed_refs(), {REF: APP})
            self.assertIn('--user', run.call_args.args[0])
        for data in ['bad row', f'{APP}\tflathub\t../../bad\tx86_64']:
            with patch.object(native.subprocess, 'run', return_value=Mock(stdout=data)):
                with self.assertRaises(RuntimeError):
                    self.manager.installed_refs()

    def test_checks_filter_branch_arch_and_unknown_apps_and_do_not_create_remotes(self):
        self.manager.installed_refs = Mock(return_value={REF: APP})
        self.manager.ensure_remote = Mock()
        self.manager.command = Mock(return_value=f'{APP}\tstable\tx86_64\n{APP}\tbeta\tx86_64\n{APP}\tstable\taarch64\n{OTHER}\tstable\tx86_64\n{APP}\tstable\tx86_64\n')
        self.assertEqual(self.manager.check_updates(), [{'appId': APP, 'ref': REF}])
        self.manager.ensure_remote.assert_called_once_with(allow_add=False)
        self.manager.command.assert_called_once_with(['remote-ls', '--user', '--app', '--updates', '--show-details', '--arch=*', '--columns=application,branch,arch', 'flathub'], timeout=120, capture=True)
        self.assertFalse(self.manager.updates['stale'])
        self.assertIsNotNone(self.manager.updates['checkedAt'])

    def test_no_installed_apps_means_no_network_or_remote_bootstrap(self):
        self.manager.installed_refs = Mock(return_value={})
        self.manager.command = Mock()
        self.manager.ensure_remote = Mock()
        self.assertEqual(self.manager.check_updates(), [])
        self.manager.command.assert_not_called()
        self.manager.ensure_remote.assert_not_called()
        self.assertFalse(self.manager.updates['stale'])

    def test_network_error_preserves_old_results_as_stale_not_up_to_date(self):
        self.manager.updates = {'checkedAt': 123, 'refs': [{'appId': APP, 'ref': REF}], 'error': None, 'stale': False}
        self.manager.installed_refs = Mock(return_value={REF: APP})
        self.manager.ensure_remote = Mock()
        self.manager.command = Mock(side_effect=RuntimeError('offline'))
        self.manager.work('check-updates', 'catalog')
        self.assertEqual(self.manager.snapshot()['state'], 'failed')
        self.assertEqual(self.manager.updates['checkedAt'], 123)
        self.assertEqual(self.manager.updates['refs'][0]['ref'], REF)
        self.assertEqual(self.manager.updates['error'], 'offline')
        self.assertTrue(self.manager.updates['stale'])

    def test_no_remote_is_added_during_update_checks(self):
        self.manager.env['FLATPAK_USER_DIR'] = str(Path(self.tmp.name) / 'flatpak')
        with patch.object(self.manager, 'command') as command:
            with self.assertRaises(RuntimeError):
                self.manager.ensure_remote(allow_add=False)
            command.assert_not_called()

    def test_update_uses_exact_user_ref_never_unscoped_update(self):
        self.manager.check_updates = Mock(return_value=[{'appId': APP, 'ref': REF}, {'appId': OTHER, 'ref': OTHER_REF}])
        self.manager.updates['refs'] = self.manager.check_updates.return_value.copy()
        self.manager.installed_refs = Mock(return_value={REF: APP, OTHER_REF: OTHER})
        self.manager.ensure_remote = Mock()
        self.manager.command = Mock()
        self.manager.work('update', APP)
        self.manager.command.assert_called_once_with(['update', '--user', '--app', '--noninteractive', '--assumeyes', REF])
        self.assertEqual(self.manager.snapshot()['state'], 'succeeded')
        self.assertEqual(self.manager.updates['refs'], [{'appId': OTHER, 'ref': OTHER_REF}])
        self.assertTrue(self.manager.updates['stale'])

    def test_update_all_stops_on_failure_and_preserves_unfinished_refs(self):
        targets = [{'appId': APP, 'ref': REF}, {'appId': OTHER, 'ref': OTHER_REF}]
        self.manager.check_updates = Mock(return_value=targets)
        self.manager.updates['refs'] = targets.copy()
        self.manager.installed_refs = Mock(return_value={REF: APP, OTHER_REF: OTHER})
        self.manager.ensure_remote = Mock()
        self.manager.command = Mock(side_effect=[None, RuntimeError('download failed')])
        self.manager.work('update-all', 'catalog')
        self.assertEqual(self.manager.snapshot()['state'], 'failed')
        self.assertEqual(self.manager.updates['refs'], [targets[1]])
        self.assertEqual(self.manager.command.call_count, 2)

    def test_uninstalled_or_replaced_app_is_not_reinstalled_by_update(self):
        self.manager.check_updates = Mock(return_value=[{'appId': APP, 'ref': REF}])
        self.manager.installed_refs = Mock(return_value={})
        self.manager.ensure_remote = Mock()
        self.manager.command = Mock()
        self.manager.work('update', APP)
        self.assertEqual(self.manager.snapshot()['state'], 'failed')
        self.manager.command.assert_not_called()

    def test_automatic_opt_out_skips_remaining_apps(self):
        self.manager.settings['mode'] = 'update'
        self.manager.job['source'] = 'automatic'
        self.manager.check_updates = Mock(return_value=[{'appId': APP, 'ref': REF}, {'appId': OTHER, 'ref': OTHER_REF}])
        self.manager.installed_refs = Mock(return_value={REF: APP, OTHER_REF: OTHER})
        self.manager.ensure_remote = Mock()
        self.manager.command = Mock(side_effect=lambda args: self.manager.set_policy('off'))
        self.manager.work('update-all', 'catalog')
        self.manager.command.assert_called_once()
        self.assertEqual(self.manager.snapshot()['state'], 'failed')
        self.assertIn('turned off', self.manager.snapshot()['error'])

    def test_opt_out_rechecked_atomically_at_subprocess_start(self):
        self.manager.job['source'] = 'automatic'
        self.manager.settings['mode'] = 'off'
        with patch.object(native.subprocess, 'Popen') as proc:
            with self.assertRaises(RuntimeError):
                self.manager.command(['update', '--user', REF])
            proc.assert_not_called()

    def test_scheduler_startup_delay_daily_throttle_busy_and_reboot(self):
        self.manager.set_policy('check')
        self.manager.job = None
        with patch.object(native.threading, 'Thread') as worker:
            self.manager.scheduled_tick(now=159)
            worker.assert_not_called()
            self.manager.scheduled_tick(now=160)
            worker.return_value.start.assert_called_once()
            self.assertEqual(self.manager.snapshot()['source'], 'automatic')
            self.assertEqual(self.manager.snapshot()['action'], 'check-updates')
            self.assertEqual(json.loads(self.path.read_text())['lastAttemptAt'], 160)
            self.manager.scheduled_tick(now=160+native.AUTO_INTERVAL)
            self.assertEqual(worker.call_count, 1)  # still busy
        reloaded = native.NativeApps(CATALOG, self.path)
        reloaded.started_at = 100
        with patch.object(native.threading, 'Thread') as worker:
            reloaded.scheduled_tick(now=161)
            worker.assert_not_called()
            reloaded.scheduled_tick(now=160+native.AUTO_INTERVAL)
            worker.assert_called_once()

    def test_scheduler_update_mode_and_failure_throttle(self):
        self.manager.set_policy('update')
        self.manager.job = None
        with patch.object(native.threading, 'Thread'):
            self.manager.scheduled_tick(now=500)
            self.assertEqual(self.manager.snapshot()['action'], 'update-all')
        self.manager.job['state'] = 'failed'
        with patch.object(self.manager, 'start') as start:
            self.manager.scheduled_tick(now=501)
            start.assert_not_called()
        self.manager.set_policy('off')
        with self.assertRaises(ValueError):
            self.manager.start('update-all', 'catalog', automatic=True, now=100000)

    def test_manual_checks_share_the_job_lock_and_delay_scheduled_checks(self):
        with self.assertRaises(BlockingIOError):
            self.manager.start('check-updates', 'catalog')
        self.manager.job = None
        with patch.object(native.threading, 'Thread'):
            self.manager.start('check-updates', 'catalog', now=500)
        self.assertEqual(self.manager.snapshot()['source'], 'manual')
        self.assertEqual(self.manager.settings['lastAttemptAt'], 500)
        for action, target in [('check-updates', APP), ('update-all', APP), ('update', 'catalog')]:
            with self.assertRaises(ValueError):
                self.manager.start(action, target)

    def test_metadata_capture_separates_warnings_and_limits_output(self):
        with patch.object(native, 'FLATPAK', sys.executable):
            output = self.manager.command(['-c', 'import sys; print("metadata"); print("warning", file=sys.stderr)'], capture=True)
            self.assertEqual(output, 'metadata\n')
            self.assertIn('warning', self.manager.snapshot()['output'])
            with patch.object(native, 'MAX_QUERY_OUTPUT', 10):
                with self.assertRaises(RuntimeError):
                    self.manager.command(['-c', 'print("x"*20)'], capture=True)


if __name__ == '__main__':
    unittest.main()
