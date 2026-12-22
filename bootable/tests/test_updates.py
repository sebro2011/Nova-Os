"""Test update classification offline, without the host's package database."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import SimpleNamespace as Record
import unittest

ROOT = Path(__file__).resolve().parents[1] / 'rootfs/usr/local'
spec = spec_from_file_location('update_catalog', ROOT / 'lib/nova/update_catalog.py')
catalog = module_from_spec(spec)
spec.loader.exec_module(catalog)

UPDATES = Record(origin='Ubuntu', archive='noble-updates')
SECURITY = Record(origin='Ubuntu', archive='noble-security')


def version(value, source=UPDATES):
    return Record(ver_str=str(value), file_list=[(source, 1)])


def updates(*packages, sources=(UPDATES, SECURITY)):
    cache = Record(packages=packages, file_list=sources)
    policy = Record(get_candidate_ver=lambda pkg: pkg.candidate)
    return catalog.list_updates(cache, policy, lambda x, y: int(x) - int(y))


class CatalogTests(unittest.TestCase):
    def test_missing_lists_are_an_error_not_an_empty_result(self):
        for sources in ([], [UPDATES], [SECURITY]):
            with self.assertRaises(RuntimeError):
                updates(sources=sources)
        self.assertEqual(updates(), [])

    def test_only_installed_packages_with_a_newer_candidate(self):
        self.assertEqual(updates(
            Record(current_ver=None),
            Record(current_ver=version(2), candidate=None),
            Record(current_ver=version(2), candidate=version(2)),
            Record(current_ver=version(2), candidate=version(1))), [])

    def test_show_security_first_including_superseded_security_fixes(self):
        self.assertEqual(updates(
            Record(name='app', current_ver=version(2), candidate=version(10),
                   version_list=[version(10), version(2, SECURITY)]),
            Record(name='kernel', current_ver=version(1), candidate=version(4),
                   version_list=[version(4), version(3, SECURITY)]),
            Record(name='browser', current_ver=version(1), candidate=version(2, SECURITY),
                   version_list=[version(2, SECURITY)])), [
            {'name': 'browser', 'version': '2', 'security': True},
            {'name': 'kernel', 'version': '4', 'security': True},
            {'name': 'app', 'version': '10', 'security': False}])

    def test_future_and_foreign_sources_do_not_label_a_security_update(self):
        other = Record(origin='Other', archive='noble-security')
        rows = updates(Record(name='editor', current_ver=version(1), candidate=version(2),
                              version_list=[version(3, SECURITY), version(2, other)]))
        self.assertFalse(rows[0]['security'])
