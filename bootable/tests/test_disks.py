"""Exercise the installer disk policy using synthetic lsblk data only."""
from importlib.machinery import SourceFileLoader
import importlib.util
from pathlib import Path
import unittest

loader = SourceFileLoader('nova_disks', str(Path(__file__).resolve().parents[1] /
                                           'rootfs/usr/local/sbin/nova-disks'))
spec = importlib.util.spec_from_loader(loader.name, loader)
disks = importlib.util.module_from_spec(spec)
loader.exec_module(disks)

FREE = dict(name='/dev/vda', type='disk', size=24 * disks.GIB, ro=False, mountpoints=[None])
PART = dict(type='part', ro=False, mountpoints=[None])


class DiskTests(unittest.TestCase):
    def test_supported_whole_disks_and_size_limit(self):
        for path in ('/dev/sda', '/dev/vdb', '/dev/xvda', '/dev/nvme0n1', '/dev/mmcblk0'):
            self.assertTrue(disks.eligible(dict(FREE, name=path, size=16 * disks.GIB, children=[PART])))
        for path in ('/dev/sda1', '/dev/mmcblk0boot1', '/dev/nvme0n1p1', '/dev/loop0', '/dev/sr0'):
            self.assertFalse(disks.eligible(dict(FREE, name=path)))
        self.assertFalse(disks.eligible(dict(FREE, size=16 * disks.GIB - 1)))
        self.assertFalse(disks.eligible(dict(FREE, type='part')))
        self.assertFalse(disks.eligible(dict(FREE, ro=True)))

    def test_mounted_live_media_swap_and_active_holders_are_excluded(self):
        for mount in ('/run/live/medium', '/', '/media/user/data', '[SWAP]'):
            self.assertFalse(disks.eligible(dict(FREE, mountpoints=[mount])))
            part = dict(PART, mountpoints=[None, mount])
            self.assertFalse(disks.eligible(dict(FREE, children=[PART, part])))
        for kind in ('lvm', 'crypt', 'raid1'):
            active = dict(PART, children=[dict(PART, type=kind)])
            self.assertFalse(disks.eligible(dict(FREE, children=[active])))
        self.assertFalse(disks.eligible(dict(FREE, mountpoints=None)))
        self.assertFalse(disks.eligible(dict(FREE, ro=None)))

    def test_device_disappearance_replacement_and_malformed_labels(self):
        available = disks.choices([dict(FREE, model='Test\nUSB\tDisk')], lambda d: '1:2:3:4')
        token, label = available['/dev/vda']
        self.assertEqual(label, '24 GiB  Test?USB?Disk')
        self.assertTrue(disks.matches(available, '/dev/vda', token))
        self.assertFalse(disks.matches(available, '/dev/vda', '1:2:5:4'))
        self.assertFalse(disks.matches({}, '/dev/vda', token))
        def disappeared(_):
            raise FileNotFoundError
        self.assertEqual(disks.choices([FREE], disappeared), {})
