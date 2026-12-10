"""Offline updater regression tests. Never install into the host's /opt or /etc."""
import hashlib
import importlib.machinery
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1] / 'rootfs/usr/local/sbin'


def load(name, file):
    loader = importlib.machinery.SourceFileLoader(name, str(ROOT / file))
    spec = importlib.util.spec_from_loader(name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


updater = load('nova_update_test', 'nova-update')
bridge = load('nova_update_bridge_test', 'nova-update-service.py')


class UpdaterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.keys_tmp = tempfile.TemporaryDirectory()
        cls.key_base = Path(cls.keys_tmp.name)
        cls.private = cls.key_base / 'test-private.pem'
        cls.public_dir = cls.key_base / 'public'
        cls.public_dir.mkdir()
        subprocess.run(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:3072', '-out', str(cls.private)], check=True, capture_output=True)
        subprocess.run(['openssl', 'pkey', '-in', str(cls.private), '-pubout', '-out', str(cls.public_dir / 'test.pem')], check=True, capture_output=True)

    @classmethod
    def tearDownClass(cls):
        cls.keys_tmp.cleanup()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        self.web = self.base / 'nova'
        self.web.mkdir()
        (self.web / 'index.html').write_text('old interface')
        self.version = self.base / 'version'
        self.version.write_text('v1\n')
        self.release = {'tag_name': 'v2', 'assets': [
            {'name': 'nova-app-v2.tar.gz', 'browser_download_url': 'https://github.com/bundle'},
            {'name': 'nova-app-v2.tar.gz.sha256', 'browser_download_url': 'https://github.com/checksum'},
            {'name': 'nova-app-v2.tar.gz.manifest.json', 'browser_download_url': 'https://github.com/manifest'},
            {'name': 'nova-app-v2.tar.gz.manifest.json.sig', 'browser_download_url': 'https://github.com/signature'}]}
        self.archive = self.make_archive()
        self.bad_checksum = False
        self.bad_signature = False
        self.tamper_archive = False
        self.manifest_changes = {}
        for name, value in [('OPT_DIR', str(self.web)), ('VERSION_FILE', str(self.version)), ('KEY_DIR', str(self.public_dir))]:
            p = patch.object(updater, name, value); p.start(); self.addCleanup(p.stop)
        p = patch.object(updater, 'fetch_json', return_value=self.release); p.start(); self.addCleanup(p.stop)
        p = patch.object(updater, 'download', side_effect=self.download); p.start(); self.addCleanup(p.stop)

    def make_archive(self, kind=None, name='index.html'):
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode='w:gz') as tar:
            info = tarfile.TarInfo(name)
            info.mode = 0o4777
            if kind:
                info.type = kind
                info.linkname = '/etc/shadow'
                tar.addfile(info)
            else:
                data = b'new interface'
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
        return raw.getvalue()

    def manifest_bytes(self):
        value = {'schema': 1, 'tag': 'v2', 'archive': 'nova-app-v2.tar.gz',
                 'sha256': hashlib.sha256(self.archive).hexdigest(), 'bytes': len(self.archive)}
        value.update(self.manifest_changes)
        return json.dumps(value, sort_keys=True).encode()

    def download(self, url, dest, limit=None):
        if url.endswith('/bundle'):
            Path(dest).write_bytes(self.archive + (b'corruption' if self.tamper_archive else b''))
        elif url.endswith('/manifest'):
            Path(dest).write_bytes(self.manifest_bytes())
        elif url.endswith('/signature'):
            manifest = self.base / 'sign-input'
            manifest.write_bytes(self.manifest_bytes())
            subprocess.run(['openssl', 'dgst', '-sha256', '-sign', str(self.private), '-out', str(dest), str(manifest)], check=True, capture_output=True)
            if self.bad_signature:
                Path(dest).write_bytes(b'invalid signature')
        else:
            checksum = '0' * 64 if self.bad_checksum else hashlib.sha256(self.archive).hexdigest()
            Path(dest).write_text(checksum + '  nova-app-v2.tar.gz\n')

    def run_command(self, command, *args):
        output = io.StringIO()
        with patch('sys.stdout', output), self.assertRaises(SystemExit) as exit:
            command(*args)
        return exit.exception.code, json.loads(output.getvalue())

    def test_check_requires_both_bundle_and_checksum(self):
        self.assertTrue(self.run_command(updater.cmd_check)[1]['updateAvailable'])
        self.release['assets'].pop()
        result = self.run_command(updater.cmd_check)[1]
        self.assertFalse(result['bundleAvailable'])
        self.assertFalse(result['updateAvailable'])

    def test_apply_stages_next_to_webroot_with_readable_modes_and_backup(self):
        real_rename = updater.os.rename
        def rename(source, target):
            if str(source).endswith('/staging'):
                self.assertEqual(Path(source).parent.parent, self.base)
            return real_rename(source, target)
        with patch.object(updater.os, 'rename', side_effect=rename):
            code, result = self.run_command(updater.cmd_apply, 'v2')
        self.assertEqual(code, 0)
        self.assertTrue(result['ok'])
        self.assertEqual((self.web / 'index.html').read_text(), 'new interface')
        self.assertEqual((self.base / 'nova.previous/index.html').read_text(), 'old interface')
        self.assertEqual((self.web / 'index.html').stat().st_mode & 0o7777, 0o644)
        self.assertEqual(self.web.stat().st_mode & 0o7777, 0o755)
        self.assertEqual(self.version.read_text(), 'v2\n')

    def test_checksum_failure_preserves_existing_interface(self):
        self.bad_checksum = True
        self.assertEqual(self.run_command(updater.cmd_apply, 'v2')[0], 4)
        self.assertEqual((self.web / 'index.html').read_text(), 'old interface')
        self.assertEqual(self.version.read_text(), 'v1\n')

    def test_changed_release_requires_new_confirmation(self):
        self.assertEqual(self.run_command(updater.cmd_apply, 'v3')[0], 5)
        self.assertEqual(self.version.read_text(), 'v1\n')

    def test_downgrades_and_unknown_or_dirty_versions_are_blocked(self):
        for current, latest in [('nova-os-v1.10.0', 'nova-os-v1.9.99'),
                                ('v2.0.0', 'v1.99.99'), ('unknown', 'v2'),
                                ('11c19ff-dirty', 'v2'), ('v1', 'v2.0.0-rc1')]:
            self.version.write_text(current)
            self.release['tag_name'] = latest
            self.assertEqual(self.run_command(updater.cmd_check)[0], 6)
            self.assertEqual(self.run_command(updater.cmd_apply, latest)[0], 6)
            self.assertEqual((self.web / 'index.html').read_text(), 'old interface')
        self.assertEqual(updater.version_number('nova-os-v1.10.0'), (1, 10, 0))
        self.assertTrue(updater.is_newer('nova-os-v1.10.0', 'nova-os-v1.9.0'))
        self.assertFalse(updater.is_newer('nova-os-v1.0.0', 'v1'))

    def test_unsafe_tags_and_archive_members_rejected(self):
        for tag in ['../escape', '/etc/test', 'a/b', 'a\nfoo']:
            self.release['tag_name'] = tag
            self.assertEqual(self.run_command(updater.cmd_check)[0], 6)
        self.release['tag_name'] = 'v2'
        for kind, name in [(tarfile.SYMTYPE, 'index.html'), (tarfile.LNKTYPE, 'index.html'),
                           (tarfile.FIFOTYPE, 'pipe'), (tarfile.CHRTYPE, 'device'), (None, '../escape')]:
            self.archive = self.make_archive(kind, name)
            self.assertEqual(self.run_command(updater.cmd_apply, 'v2')[0], 8)
            self.assertEqual((self.web / 'index.html').read_text(), 'old interface')

    def test_trust_preflight_rejects_private_material_and_allows_unconfigured_dev_build(self):
        empty = self.base / 'dev-keys'
        empty.mkdir()
        self.assertEqual(updater.trusted_keys(empty, allow_empty=True), [])
        private_copy = empty / 'misplaced.pem'
        private_copy.write_bytes(self.private.read_bytes())
        private_copy.chmod(0o600)
        with self.assertRaises(updater.UpdateError):
            updater.trusted_keys(empty, allow_empty=True)
        private_copy.unlink()
        (empty / 'private.key').write_text('not allowed')
        with self.assertRaises(updater.UpdateError):
            updater.trusted_keys(empty, allow_empty=True)

    def test_actual_untrusted_key_and_unsafe_public_key_fail(self):
        other = self.base / 'other-private.pem'
        subprocess.run(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:3072', '-out', str(other)], check=True, capture_output=True)
        with patch.object(self, 'private', other):
            self.assertEqual(self.run_command(updater.cmd_apply, 'v2')[0], 5)
        unsafe_keys = self.base / 'unsafe-keys'
        unsafe_keys.mkdir()
        public = unsafe_keys / 'writable.pem'
        public.write_bytes((self.public_dir / 'test.pem').read_bytes())
        public.chmod(0o666)
        with patch.object(updater, 'KEY_DIR', str(unsafe_keys)):
            self.assertEqual(self.run_command(updater.cmd_apply, 'v2')[0], 5)

    def test_signing_tool_uses_external_key_and_verifies_pinned_trust(self):
        source = Path(__file__).resolve().parents[2] / 'tools/sign-nova-update.py'
        spec = importlib.util.spec_from_file_location('nova_signing_tool_test', source)
        signer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(signer)
        tag = 'nova-os-v2.0.0'
        archive = self.base / f'nova-app-{tag}.tar.gz'
        archive.write_bytes(self.archive)
        output = self.base / 'signed-output'
        with patch.dict('os.environ', {'NOVA_UPDATE_SIGNING_KEY': self.private.read_text()}):
            result = signer.sign(tag, archive, output, self.public_dir)
            self.assertNotIn('NOVA_UPDATE_SIGNING_KEY', signer.os.environ)
        self.assertEqual(result['sha256'], hashlib.sha256(self.archive).hexdigest())
        self.assertEqual(len(list(output.iterdir())), 3)
        manifest = output / (archive.name + '.manifest.json')
        signature = output / (archive.name + '.manifest.json.sig')
        updater.verify_signature(manifest, signature, self.public_dir)
        manifest.write_bytes(manifest.read_bytes() + b' ')
        with self.assertRaises(updater.UpdateError):
            updater.verify_signature(manifest, signature, self.public_dir)
        with patch.dict('os.environ', {}, clear=True), self.assertRaises(ValueError):
            signer.sign(tag, archive, output, self.public_dir)

    def test_unsigned_wrong_key_and_bad_signature_fail_closed(self):
        self.bad_signature = True
        self.assertEqual(self.run_command(updater.cmd_apply, 'v2')[0], 5)
        self.assertFalse(self.run_command(updater.cmd_check)[0] == 0)
        self.bad_signature = False
        empty = self.base / 'empty-keys'
        empty.mkdir()
        with patch.object(updater, 'KEY_DIR', str(empty)):
            code, result = self.run_command(updater.cmd_apply, 'v2')
            self.assertEqual(code, 5)
            self.assertIn('No trusted', result['error'])
        self.release['assets'].pop()
        self.assertEqual(self.run_command(updater.cmd_apply, 'v2')[0], 2)
        self.assertEqual((self.web / 'index.html').read_text(), 'old interface')

    def test_authenticated_manifest_binds_tag_filename_digest_and_size(self):
        for change in [{'tag': 'v3'}, {'archive': '../other.tar.gz'}, {'bytes': True},
                       {'schema': 2}, {'sha256': 'invalid'}, {'extra': 'field'}]:
            self.manifest_changes = change
            self.assertEqual(self.run_command(updater.cmd_apply, 'v2')[0], 5)
        self.manifest_changes = {}
        self.tamper_archive = True
        self.assertEqual(self.run_command(updater.cmd_apply, 'v2')[0], 4)
        self.assertEqual((self.web / 'index.html').read_text(), 'old interface')

    def test_failed_swap_restores_previous_webroot(self):
        original = updater.os.rename
        def rename(source, target):
            if str(source).endswith('/staging'):
                raise OSError('disk error')
            return original(source, target)
        with patch.object(updater.os, 'rename', side_effect=rename):
            self.assertEqual(self.run_command(updater.cmd_apply, 'v2')[0], 5)
        self.assertEqual((self.web / 'index.html').read_text(), 'old interface')


class PowerLoss(BaseException):
    pass


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        self.web = self.base / 'nova'
        self.web.mkdir()
        (self.web / 'index.html').write_text('old')
        self.version = self.base / 'version'
        self.version.write_text('v1\n')
        self.work = Path(tempfile.mkdtemp(prefix='.nova-update-', dir=self.base))
        self.staging = self.work / 'staging'
        self.staging.mkdir()
        (self.staging / 'index.html').write_text('new')
        for name, value in [('OPT_DIR', str(self.web)), ('VERSION_FILE', str(self.version))]:
            p = patch.object(updater, name, value); p.start(); self.addCleanup(p.stop)

    def publish(self):
        updater.publish(self.staging, self.work, 'v1', 'v2')

    def interrupt(self, point):
        rename, write = updater.os.rename, updater.atomic_write
        def stopped_rename(source, target):
            rename(source, target)
            if (point == 'old-moved' and Path(target) == self.base / 'nova.previous') or (point == 'new-published' and Path(source) == self.staging):
                raise PowerLoss()
        def stopped_write(path, *args, **kwargs):
            write(path, *args, **kwargs)
            if ((point == 'journal' and Path(path) == updater.journal_path())
                    or (point == 'version' and Path(path) == self.version)
                    or (point == 'metadata' and Path(path).name == '.nova-previous.json')):
                raise PowerLoss()
        with patch.object(updater.os, 'rename', side_effect=stopped_rename), patch.object(updater, 'atomic_write', side_effect=stopped_write):
            with self.assertRaises(PowerLoss):
                self.publish()

    def assert_restored(self):
        self.assertEqual((self.web / 'index.html').read_text(), 'old')
        self.assertEqual(self.version.read_text(), 'v1\n')
        self.assertFalse(updater.journal_path().exists())
        self.assertFalse(self.work.exists())
        self.assertFalse(updater.recover_transaction())

    def test_recovery_before_any_rename(self):
        self.interrupt('journal')
        self.assertTrue(updater.recover_transaction())
        self.assert_restored()

    def test_recovery_after_old_directory_moved(self):
        self.interrupt('old-moved')
        self.assertFalse(self.web.exists())
        updater.recover_transaction()
        self.assert_restored()

    def test_recovery_after_new_directory_published(self):
        self.interrupt('new-published')
        self.assertEqual((self.web / 'index.html').read_text(), 'new')
        updater.recover_transaction()
        self.assert_restored()

    def test_recovery_after_version_marker_changed(self):
        self.interrupt('version')
        self.assertEqual(self.version.read_text(), 'v2\n')
        updater.recover_transaction()
        self.assert_restored()

    def test_recovery_after_backup_metadata_written(self):
        self.interrupt('metadata')
        updater.recover_transaction()
        self.assert_restored()

    def test_committed_transaction_is_not_rolled_back_on_next_boot(self):
        self.publish()
        self.assertFalse(updater.journal_path().exists())
        self.assertFalse(updater.recover_transaction())
        self.assertEqual((self.web / 'index.html').read_text(), 'new')
        self.assertEqual(self.version.read_text(), 'v2\n')
        self.assertEqual((self.base / 'nova.previous/index.html').read_text(), 'old')

    def test_unknown_directories_and_tampered_journals_are_not_deleted(self):
        self.interrupt('new-published')
        updater.os.rename(self.web, self.work / 'unrelated')
        self.web.mkdir()
        (self.web / 'keep').write_text('do not delete')
        with self.assertRaises(updater.UpdateError):
            updater.recover_transaction()
        self.assertEqual((self.web / 'keep').read_text(), 'do not delete')
        state = json.loads(updater.journal_path().read_text())
        state['work'] = '../outside'
        updater.journal_path().write_text(json.dumps(state))
        with self.assertRaises(updater.UpdateError):
            updater.recover_transaction()
        self.assertTrue(updater.journal_path().exists())

    def test_failed_rollback_keeps_journal_and_retries_safely_later(self):
        original = updater.atomic_write
        def fail_version(path, *args, **kwargs):
            if Path(path) == self.version:
                raise OSError('disk full')
            return original(path, *args, **kwargs)
        with patch.object(updater, 'atomic_write', side_effect=fail_version), self.assertRaises(updater.UpdateError):
            self.publish()
        self.assertTrue(updater.journal_path().exists())
        updater.recover_transaction()
        self.assert_restored()


class BridgeTests(unittest.TestCase):
    def wait(self, manager):
        for _ in range(100):
            status = manager.status()
            if status['job']['state'] != 'running':
                return status['job']
            time.sleep(.005)
        self.fail('worker did not finish')

    def test_serialization_check_before_apply_and_failure_status(self):
        manager = bridge.Manager()
        with self.assertRaises(ValueError):
            manager.start('apply', 'v2')
        gate = threading.Event()
        manager.execute = lambda *_: (gate.wait(1), {'current': 'v1', 'latest': 'v2', 'updateAvailable': True, 'signatureVerified': True})[1]
        manager.start('check')
        with self.assertRaises(ValueError):
            manager.start('check')
        gate.set()
        self.assertEqual(self.wait(manager)['state'], 'succeeded')
        with self.assertRaises(ValueError):
            manager.start('apply', 'v3')
        def fail(*_):
            raise ValueError('checksum mismatch')
        manager.execute = fail
        manager.start('apply', 'v2')
        self.assertEqual(self.wait(manager)['error'], 'checksum mismatch')

    def test_fixed_command_clean_environment_long_timeout(self):
        manager = bridge.Manager()
        def run(command, **kwargs):
            self.assertEqual(command, ['/usr/bin/python3', '-I', '/usr/local/sbin/nova-update', '--apply', 'v2'])
            self.assertEqual(kwargs['timeout'], 600)
            self.assertNotIn('NOVA_OPT_DIR', kwargs['env'])
            self.assertNotIn('shell', kwargs)
            kwargs['stdout'].write(b'{"ok":true,"version":"v2"}')
            return type('Result', (), {'returncode': 0})()
        with patch.object(bridge.subprocess, 'run', side_effect=run):
            self.assertTrue(manager.execute('apply', 'v2')['ok'])

    def test_http_security_and_status_reattachment(self):
        manager = bridge.Manager()
        manager.execute = lambda *_: {'current': 'v1', 'latest': 'v2', 'bundleAvailable': True, 'updateAvailable': True, 'signatureVerified': True}
        server = bridge.make_server(('127.0.0.1', 0), manager)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        url = 'http://127.0.0.1:' + str(server.server_port)
        headers = {'Host': '127.0.0.1:8080', 'X-Nova-Update': '1', 'Origin': bridge.ORIGIN, 'Content-Type': 'application/json'}
        def request(path, data=None, change=None):
            h = {**headers, **(change or {})}
            req = urllib.request.Request(url + path, headers=h, data=data)
            try:
                with urllib.request.urlopen(req) as response:
                    return response.status, json.load(response)
            except urllib.error.HTTPError as error:
                return error.code, json.load(error)
        for change in [{'Origin': 'https://evil.example'}, {'Host': 'evil.example'}, {'X-Nova-Update': ''}, {'Sec-Fetch-Site': 'cross-site'}]:
            self.assertEqual(request('/actions', b'{"action":"check"}', change)[0], 403)
        self.assertEqual(request('/actions', b'{"action":"exec","command":"id"}')[0], 409)
        self.assertEqual(request('/actions', b'{"action":"check","url":"https://evil.example"}')[0], 409)
        self.assertEqual(request('/actions', b'{"action":"check"}')[0], 202)
        self.wait(manager)
        status, payload = request('/status')
        self.assertEqual(status, 200)
        self.assertEqual(payload['job']['state'], 'succeeded')
        self.assertEqual(request('/actions', b'{"action":"apply","expected":"v2"}', {'Origin': ''})[0], 403)


if __name__ == '__main__':
    unittest.main()
