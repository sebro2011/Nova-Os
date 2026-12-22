"""Read APT candidates after PackageKit refreshes the lists. No dpkg writes."""
import json


def list_updates(cache, policy, compare):
    archives = {source.archive for source in cache.file_list if source.origin == 'Ubuntu'}
    # The ISO intentionally ships empty lists. A missing index is not zero updates.
    if not {'noble-updates', 'noble-security'} <= archives:
        raise RuntimeError('Ubuntu update indexes unavailable')

    updates = []
    for package in cache.packages:
        current = package.current_ver
        if current is None:
            continue
        candidate = policy.get_candidate_ver(package)
        if candidate is None or compare(candidate.ver_str, current.ver_str) <= 0:
            continue
        # A newer -updates build can supersede a pending -security version.
        security = any(
            compare(ver.ver_str, current.ver_str) > 0
            and compare(ver.ver_str, candidate.ver_str) <= 0
            and any(origin.origin == 'Ubuntu' and origin.archive == 'noble-security'
                    for origin, _ in ver.file_list)
            for ver in package.version_list
        )
        updates.append({'name': package.name, 'version': candidate.ver_str,
                        'security': security})
    return sorted(updates, key=lambda item: (not item['security'], item['name']))


if __name__ == '__main__':
    import apt_pkg
    apt_pkg.init()
    cache = apt_pkg.Cache(None)
    print(json.dumps(list_updates(cache, apt_pkg.DepCache(cache), apt_pkg.version_compare)))
