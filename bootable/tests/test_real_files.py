"""Real temp-directory I/O + loopback HTTP. No home data, mounts, or VM boots."""
import importlib.util
import http.client
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from urllib.parse import urlencode
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('nova_files', ROOT / 'bootable/rootfs/usr/local/sbin/nova-files.py')
files = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(files)


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name) / 'home'
        self.home.mkdir()
        for name in files.ROOTS.values():
            (self.home / name).mkdir()
        self.docs = self.home / 'Documents'
        self.store = files.FileStore(self.home)
        self.outside = Path(self.temp.name) / 'secret.txt'
        self.outside.write_text('DO NOT TOUCH')

    def test_status_is_metadata_only_and_does_not_create_files(self):
        before = sorted(str(path) for path in self.home.rglob('*'))
        status = self.store.status()
        self.assertEqual(len(status['roots']), 6)
        self.assertTrue(all(root['available'] for root in status['roots']))
        self.assertEqual(sorted(str(path) for path in self.home.rglob('*')), before)
        (self.home / 'Videos').rmdir()
        self.assertFalse(self.store.status()['roots'][-1]['available'])

    def test_create_browse_utf8_edit_and_binary_download(self):
        self.store.create('documents', [], 'Work', 'folder')
        self.store.create('documents', ['Work'], 'සටහන්.txt', 'file', 'ආයුබෝවන්'.encode())
        listing = self.store.listing('documents', ['Work'])
        self.assertEqual(listing['entries'][0]['name'], 'සටහන්.txt')
        original = self.store.read('documents', ['Work', 'සටහන්.txt'], text=True)
        saved = self.store.save('documents', ['Work', 'සටහන්.txt'], 'New content', original['version'])
        self.assertNotEqual(original['version'], saved['version'])
        self.assertEqual(self.store.read('documents', ['Work', 'සටහන්.txt']), b'New content')
        self.store.create('downloads', [], 'picture.bin', 'file', bytes([0, 255, 1]))
        self.assertEqual(self.store.read('downloads', ['picture.bin']), bytes([0, 255, 1]))

    def test_mutations_never_overwrite_existing_names(self):
        self.store.create('documents', [], 'one.txt', 'file', b'one')
        self.store.create('documents', [], 'two.txt', 'file', b'two')
        with self.assertRaises(FileExistsError):
            self.store.create('documents', [], 'one.txt', 'file', b'bad')
        with self.assertRaises(FileExistsError):
            self.store.rename('documents', ['two.txt'], 'one.txt')
        self.assertEqual((self.docs / 'one.txt').read_bytes(), b'one')
        self.assertFalse(any(path.name.startswith('.nova-write-') for path in self.docs.iterdir()))

    def test_external_edits_conflict_and_keep_disk_data(self):
        (self.docs / 'Draft.txt').write_text('before')
        original = self.store.read('documents', ['Draft.txt'], text=True)
        (self.docs / 'Draft.txt').write_text('changed outside NOVA')
        with self.assertRaises(files.FileError) as error:
            self.store.save('documents', ['Draft.txt'], 'my draft', original['version'])
        self.assertEqual(error.exception.code, 409)
        self.assertEqual((self.docs / 'Draft.txt').read_text(), 'changed outside NOVA')

    def test_path_and_root_injection_rejected_for_every_operation(self):
        for root in ['../../etc', '/', '.config', 'home', [], None]:
            with self.assertRaises(files.FileError):
                self.store.listing(root, [])
        for name in ['..', '.', '.ssh', 'a/b', 'a\\b', '', '\x00', 'new\nline', 'x'*256]:
            with self.assertRaises(files.FileError):
                self.store.create('documents', [], name, 'file')
            with self.assertRaises(files.FileError):
                self.store.listing('documents', [name])
        for path in ['../../etc', {'path': 'bad'}, ['okay']*33]:
            with self.assertRaises(files.FileError):
                self.store.listing('documents', path)
        for operation in [lambda: self.store.rename('documents', [], 'new'), lambda: self.store.trash('documents', [])]:
            with self.assertRaises(files.FileError):
                operation()
        self.assertEqual(self.outside.read_text(), 'DO NOT TOUCH')

    def test_symlink_file_parent_and_root_and_hardlinks_are_blocked(self):
        (self.docs / 'Link.txt').symlink_to(self.outside)
        (self.docs / 'Outside').symlink_to(self.outside.parent, target_is_directory=True)
        os.link(self.outside, self.docs / 'Hard.txt')
        listing = self.store.listing('documents', [])
        self.assertTrue(all(entry['kind'] == 'blocked' for entry in listing['entries']))
        for name in ['Link.txt', 'Hard.txt']:
            with self.assertRaises((files.FileError, OSError)):
                self.store.read('documents', [name], text=True)
            with self.assertRaises((files.FileError, OSError)):
                self.store.rename('documents', [name], 'renamed')
            with self.assertRaises((files.FileError, OSError)):
                self.store.trash('documents', [name])
        with self.assertRaises(OSError):
            self.store.create('documents', ['Outside'], 'secret.txt', 'file')
        (self.home / 'Videos').rmdir()
        (self.home / 'Videos').symlink_to(self.outside.parent, target_is_directory=True)
        with self.assertRaises(OSError):
            self.store.listing('videos', [])
        self.assertEqual(self.outside.read_text(), 'DO NOT TOUCH')

    def test_fifo_and_binary_text_are_not_read_as_documents(self):
        os.mkfifo(self.docs / 'Pipe.txt')
        with self.assertRaises(files.FileError):
            self.store.read('documents', ['Pipe.txt'], text=True)
        for content in [b'\xff\xfe', b'hello\x00world']:
            (self.docs / 'Binary.txt').write_bytes(content)
            with self.assertRaises(files.FileError) as error:
                self.store.read('documents', ['Binary.txt'], text=True)
            self.assertEqual(error.exception.code, 415)

    def test_size_limits_and_listing_cap(self):
        (self.docs / 'Large.txt').write_bytes(b'a'*100)
        with patch.object(files, 'TEXT_LIMIT', 10):
            with self.assertRaises(files.FileError) as error:
                self.store.read('documents', ['Large.txt'], text=True)
            self.assertEqual(error.exception.code, 413)
        for i in range(6):
            (self.docs / f'{i}.txt').write_text('')
        with patch.object(files, 'LIST_LIMIT', 3):
            result = self.store.listing('documents', [])
            self.assertTrue(result['truncated'])
            self.assertLessEqual(len(result['entries']), 3)
        with patch.object(files, 'UPLOAD_LIMIT', 2):
            with self.assertRaises(files.FileError):
                self.store.create('downloads', [], 'Big.bin', 'file', b'123')

    def test_trash_restore_tree_and_conflict_without_permanent_deletion(self):
        self.store.create('documents', [], 'Project', 'folder')
        self.store.create('documents', ['Project'], 'a.txt', 'file', b'keep')
        self.store.trash('documents', ['Project'])
        self.assertFalse((self.docs / 'Project').exists())
        entry = self.store.trash_list('documents')['entries'][0]
        self.assertEqual(entry['path'], ['Project'])
        self.assertEqual(self.store.listing('documents', [])['entries'], [])
        (self.docs / 'Project').mkdir()
        with self.assertRaises(FileExistsError):
            self.store.restore('documents', entry['id'])
        self.assertEqual(len(self.store.trash_list('documents')['entries']), 1)
        (self.docs / 'Project').rmdir()
        self.store.restore('documents', entry['id'])
        self.assertEqual((self.docs / 'Project/a.txt').read_bytes(), b'keep')
        self.assertEqual(self.store.trash_list('documents')['entries'], [])

    def test_trash_metadata_tampering_and_symlink_do_not_escape(self):
        (self.docs / 'a.txt').write_text('data')
        self.store.trash('documents', ['a.txt'])
        entry = self.store.trash_list('documents')['entries'][0]
        metadata = self.docs / '.nova-trash/info' / entry['id']
        metadata.write_text(json.dumps({'path': ['..', 'secret.txt'], 'deletedAt': 1}))
        with self.assertRaises(files.FileError):
            self.store.restore('documents', entry['id'])
        self.assertEqual(self.store.trash_list('documents')['skipped'], 1)
        self.assertEqual(self.outside.read_text(), 'DO NOT TOUCH')
        metadata.unlink()
        metadata.symlink_to(self.outside)
        with self.assertRaises((OSError, files.FileError)):
            self.store.restore('documents', entry['id'])
        with self.assertRaises(files.FileError):
            self.store.restore('documents', '../../secret.txt')

    def test_trash_internal_directory_symlink_is_refused(self):
        (self.docs / 'a.txt').write_text('keep')
        (self.docs / '.nova-trash').symlink_to(self.outside.parent, target_is_directory=True)
        with self.assertRaises(OSError):
            self.store.trash('documents', ['a.txt'])
        self.assertEqual((self.docs / 'a.txt').read_text(), 'keep')

    def test_no_unsafe_rename_fallback(self):
        (self.docs / 'a.txt').write_text('keep')
        with patch.object(files, 'RENAME', None):
            with self.assertRaises(files.FileError):
                self.store.rename('documents', ['a.txt'], 'b.txt')
        self.assertEqual((self.docs / 'a.txt').read_text(), 'keep')

    def test_failed_atomic_write_keeps_original_and_cleans_temp(self):
        (self.docs / 'a.txt').write_text('keep')
        opened = self.store.read('documents', ['a.txt'], text=True)
        with patch.object(files.os, 'replace', side_effect=OSError('disk failed')):
            with self.assertRaises(OSError):
                self.store.save('documents', ['a.txt'], 'new', opened['version'])
        self.assertEqual((self.docs / 'a.txt').read_text(), 'keep')
        self.assertFalse(any(path.name.startswith('.nova-write-') for path in self.docs.iterdir()))


class HttpTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name)
        for name in files.ROOTS.values():
            (self.home / name).mkdir()
        self.server = files.make_server(('127.0.0.1', 0), files.FileStore(self.home))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.token = None

    def tearDown(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join(); self.temp.cleanup()

    def request(self, method, path, data=None, headers=None, raw=False):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=2)
        standard = {'Host': '127.0.0.1:8080', 'X-Nova-Files': '1', 'Origin': files.ORIGIN, 'Content-Type': 'application/json'}
        if self.token:
            standard['Authorization'] = self.token
        standard.update(headers or {})
        body = data if raw else json.dumps(data) if data is not None else None
        connection.request(method, path, body=body, headers=standard)
        response = connection.getresponse()
        result = response.read()
        response_headers = dict(response.getheaders())
        code = response.status
        connection.close()
        return code, result, response_headers

    def connect(self):
        code, raw, _ = self.request('POST', '/connect', {})
        self.assertEqual(code, 200)
        self.token = json.loads(raw)['token']

    def test_status_no_file_access_before_explicit_session_grant(self):
        code, data, _ = self.request('GET', '/status')
        self.assertEqual(code, 200)
        self.assertEqual(len(json.loads(data)['roots']), 6)
        self.assertEqual(self.server.sessions, {})
        self.assertEqual(self.request('GET', '/list?'+urlencode({'root': 'documents', 'path': '[]'}))[0], 401)
        self.assertEqual(self.request('POST', '/actions', {'action':'create','root':'documents','path':[],'payload':{'name':'x','kind':'file'}})[0], 401)
        self.connect()
        self.assertEqual(self.request('GET', '/list?'+urlencode({'root': 'documents', 'path': '[]'}))[0], 200)
        self.assertEqual(self.request('POST', '/disconnect', {})[0], 200)
        self.assertEqual(self.request('GET', '/list?'+urlencode({'root': 'documents', 'path': '[]'}))[0], 401)

    def test_csrf_rebinding_form_posts_and_cross_site_reads_are_denied(self):
        self.connect()
        for headers in [{'Host': 'evil.invalid'}, {'Origin': 'https://evil.invalid'}, {'X-Nova-Files': ''}, {'Origin': ''}, {'Sec-Fetch-Site': 'cross-site'}]:
            self.assertEqual(self.request('POST', '/connect', {}, headers)[0], 403)
            self.assertEqual(self.request('GET', '/status', headers=headers)[0], 403)
        self.assertEqual(self.request('POST', '/connect', '{}', {'Content-Type': 'text/plain'}, raw=True)[0], 413)

    def test_text_roundtrip_and_attachment_not_active_html(self):
        self.connect()
        create = {'action':'create','root':'documents','path':[],'payload':{'name':'page.html','kind':'file'}}
        self.assertEqual(self.request('POST', '/actions', create)[0], 200)
        query = urlencode({'root': 'documents', 'path': '["page.html"]'})
        _, raw, _ = self.request('GET', '/text?'+query)
        version = json.loads(raw)['version']
        save = {'action':'save','root':'documents','path':['page.html'],'payload':{'content':'<script>evil()</script>','version':version}}
        self.assertEqual(self.request('POST', '/actions', save)[0], 200)
        code, body, headers = self.request('GET', '/download?'+query)
        self.assertEqual(code, 200)
        self.assertEqual(body, b'<script>evil()</script>')
        self.assertEqual(headers['Content-Type'], 'application/octet-stream')
        self.assertEqual(headers['Content-Disposition'], 'attachment')
        self.assertIn('sandbox', headers['Content-Security-Policy'])
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertEqual(headers['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(self.request('POST', '/actions', save)[0], 409)

    def test_raw_upload_no_overwrite_expiry_and_input_bounds(self):
        self.connect()
        route = '/upload?'+urlencode({'root': 'downloads', 'path': '[]', 'name': 'a.bin'})
        self.assertEqual(self.request('POST', route, b'\x00\xff', {'Content-Type': 'application/octet-stream'}, raw=True)[0], 200)
        self.assertEqual(self.request('POST', route, b'bad', {'Content-Type': 'application/octet-stream'}, raw=True)[0], 409)
        self.assertEqual((self.home / 'Downloads/a.bin').read_bytes(), b'\x00\xff')
        with patch.object(files, 'UPLOAD_LIMIT', 1):
            self.assertEqual(self.request('POST', route, b'12', {'Content-Type': 'application/octet-stream'}, raw=True)[0], 413)
        self.assertEqual(self.request('POST', '/actions', {'action':'exec','root':'documents','path':[],'payload':{'command':'id'}})[0], 400)
        self.assertEqual(self.request('GET', '/list?'+urlencode({'root':'documents','path':'[".."]'}))[0], 400)
        self.server.sessions[self.token] = time.monotonic() - 1
        self.assertEqual(self.request('GET', '/list?'+urlencode({'root':'documents','path':'[]'}))[0], 401)


if __name__ == '__main__':
    unittest.main()
