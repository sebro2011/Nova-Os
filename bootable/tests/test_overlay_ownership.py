"""No root needed: inspect the exact production overlay archive's owner headers."""
import io
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


class OverlayOwnershipTests(unittest.TestCase):
    def test_all_headers_are_image_root_not_checkout_owner(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary)
            (source / 'etc/sudoers.d').mkdir(parents=True)
            rule = source / 'etc/sudoers.d/nova-install'
            rule.write_text('test fixture, never installed')
            rule.chmod(0o440)
            (source / 'policy-link').symlink_to('etc/sudoers.d/nova-install')
            archive = subprocess.run(
                ['bash', '-c', 'source "$1"; nova_rootfs_overlay_archive "$2"',
                 'overlay-test', str(ROOT / 'bootable/lib/rootfs-overlay.sh'), str(source)],
                check=True, capture_output=True).stdout
            with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
                members = tar.getmembers()
                self.assertGreater(len(members), 3)
                self.assertTrue(all((member.uid, member.gid) == (0, 0) for member in members))
                self.assertEqual(tar.getmember('./etc/sudoers.d/nova-install').mode, 0o440)
                self.assertTrue(tar.getmember('./policy-link').issym())
            self.assertEqual(rule.read_text(), 'test fixture, never installed')

    def test_builder_uses_normalized_archive_not_recursive_chown(self):
        builder = (ROOT / 'bootable/build-iso.sh').read_text()
        self.assertIn('nova_rootfs_overlay_archive "${REPO_ROOT}/bootable/rootfs"', builder)
        self.assertNotIn('chown -R root:root "${ROOTFS}"', builder)
        self.assertIn("stat -c '%u:%g'", builder)


if __name__ == '__main__':
    unittest.main()
