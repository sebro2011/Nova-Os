#!/usr/bin/env python3
"""Sign an exact release manifest. Private key is external or runner-secret only."""
import argparse
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
loader = importlib.machinery.SourceFileLoader('nova_sign_verify', str(ROOT / 'bootable/rootfs/usr/local/sbin/nova-update'))
spec = importlib.util.spec_from_loader(loader.name, loader)
verifier = importlib.util.module_from_spec(spec)
loader.exec_module(verifier)


def sign(tag, archive, output, keys, key_file=None):
    if not re.fullmatch(r'nova-os-v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)', tag):
        raise ValueError('Signing requires an exact stable nova-os-vMAJOR.MINOR.PATCH tag.')
    archive, output = Path(archive), Path(output)
    name = f'nova-app-{tag}.tar.gz'
    if archive.name != name or archive.is_symlink() or not archive.is_file() or not 0 < archive.stat().st_size <= verifier.MAX_ARCHIVE:
        raise ValueError('Invalid release archive name, type or size.')
    # Remove the secret from the environment BEFORE any child process runs.
    secret = os.environ.pop('NOVA_UPDATE_SIGNING_KEY', None)
    with tempfile.TemporaryDirectory(prefix='nova-release-sign-') as temporary:
        work = Path(temporary)
        if key_file:
            private = Path(key_file).resolve(strict=True)
            if ROOT == private or ROOT in private.parents:
                raise ValueError('Private signing keys must live outside the repository.')
        elif secret:
            private = work / 'private.pem'
            private.touch(mode=0o600)
            private.write_text(secret)
        else:
            raise ValueError('Missing external signing key. Configure the release secret; never generate or commit a substitute key.')
        secret = None
        manifest = {'schema': 1, 'tag': tag, 'archive': name,
                    'sha256': verifier.sha256_file(archive), 'bytes': archive.stat().st_size}
        manifest_path = work / (name + '.manifest.json')
        manifest_path.write_text(json.dumps(manifest, sort_keys=True, separators=(',', ':')) + '\n')
        signature_path = work / (manifest_path.name + '.sig')
        subprocess.run(['/usr/bin/openssl', 'dgst', '-sha256', '-sign', str(private),
                        '-out', str(signature_path), str(manifest_path)],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=20)
        # Publishing with the wrong secret/key pairing MUST fail. Reuse the
        # exact updater verifier/policy against keys destined for the image.
        verifier.verify_signature(manifest_path, signature_path, keys)
        output.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(manifest_path, output / manifest_path.name)
        shutil.copyfile(signature_path, output / signature_path.name)
        (output / (name + '.sha256')).write_text(manifest['sha256'] + '  ' + name + '\n')
    return manifest


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tag', required=True)
    parser.add_argument('--archive', required=True)
    parser.add_argument('--output-dir', required=True)
    parser.add_argument('--public-keys', default=str(ROOT / 'bootable/rootfs/usr/share/nova/update-keys'))
    parser.add_argument('--key-file', help='External private-key path for offline signing; never a repository file.')
    args = parser.parse_args()
    try:
        sign(args.tag, args.archive, args.output_dir, args.public_keys, args.key_file)
    except Exception:
        parser.exit(1, 'Signing failed: check tag/archive, external key or signing secret, and matching pinned RSA public key. No private-key content was logged.\n')
    print('Signed manifest, detached signature and checksum verified against image trust roots.')
