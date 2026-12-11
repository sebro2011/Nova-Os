"""Safety/unit checks only; actual installation is run in GitHub-hosted QEMU."""
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock

SPEC = importlib.util.spec_from_file_location('installed_smoke', Path(__file__).resolve().parents[2] / 'tools/test-installed-iso.py')
TEST = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(TEST)


class DisposableVMTests(unittest.TestCase):
    def test_keyboard(self):
        self.assertEqual(TEST.keycode('E'), 'shift-e')
        self.assertEqual(TEST.keycode('\n'), 'ret')
        for char in "printf '%s\\n' abc > /home/nova/Documents/test-file.txt; sync\n":
            self.assertIsInstance(TEST.keycode(char), str)
        with self.assertRaises(ValueError):
            TEST.keycode('\x1b')

    def test_grub_timer_paused_for_ocr_without_duplicate_capture(self):
        vm = TEST.VM.__new__(TEST.VM)
        vm.process = Mock()
        vm.process.poll.return_value = None
        vm.qmp = Mock()
        vm.screen = Mock(return_value='persistent install safe graphics')
        vm.key = Mock()
        vm.wait('grub-live-menu', lambda text: 'install' in text)
        vm.screen.assert_called_once_with('grub-live-menu', save=True)
        self.assertEqual([call.args for call in vm.qmp.execute.call_args_list], [('stop',), ('cont',)])
        vm.key.assert_called_once_with('up')

    def test_no_host_disk_or_shared_network(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            disk = work / 'disposable.qcow2'
            disk.touch()
            iso = work / 'test.iso'
            for firmware in ('bios', 'uefi'):
                with self.subTest(firmware=firmware):
                    optical = TEST.vm_command(iso, disk, work, work, firmware, True)
                    installed = TEST.vm_command(iso, disk, work, work, firmware, False)
                    self.assertIn('-cdrom', optical)
                    self.assertNotIn('-cdrom', installed)
                    self.assertNotIn(str(iso), installed)
                    self.assertEqual(installed[installed.index('-nic') + 1], 'none')
                    self.assertIn(f'file={disk},format=qcow2,if=virtio', installed)
                    self.assertNotIn('-virtfs', installed)
                    self.assertNotIn('-kernel', installed)
                    self.assertNotIn('-append', installed)
                    self.assertNotIn('-fsdev', installed)
                    self.assertNotIn('-snapshot', installed)
                    self.assertNotIn('sudo', installed)

    def test_refuse_outside_disk_wrong_name_and_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            for disk in (Path('/dev/vda'), work / 'other.qcow2', work / 'disposable.qcow2'):
                with self.subTest(disk=disk), self.assertRaises(ValueError):
                    TEST.vm_command(work / 'test.iso', disk, work, work, 'bios', True)
            (work / 'disposable.qcow2').symlink_to('/dev/null')
            with self.assertRaises(ValueError):
                TEST.vm_command(work / 'test.iso', work / 'disposable.qcow2', work, work, 'bios', True)


if __name__ == '__main__':
    unittest.main()
