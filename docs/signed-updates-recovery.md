# Signed interface updates and interrupted-transaction recovery

## Current status — important provisioning gate

The source implements pinned-key signature verification, release signing tooling,
protocol-v2 UI/service checks and a journalled interface/version transaction.
**No production public key is provisioned and no production private key has been
created, read, committed or configured by this session.** Synthetic test keys
exist only in disposable temporary directories and are deleted after tests.

An existing release with only ISO/archive/checksum is **not** a signed update.
Tagged release builds now fail unless an external signing secret matches a
reviewed public key included in the image. This is deliberate, not a reason to
fall back to SHA-256-only verification. A read-only build preflight rejects misplaced private/malformed PEMs or unsafe
trust-directory permissions before overlay copying; an empty development trust
directory is allowed but cannot authorize updates. Neither the release workflow nor an ISO/VM was
run during implementation. Actual GitHub secret configuration was not inspected.

## Authenticated assets

For stable tag `nova-os-vMAJOR.MINOR.PATCH`, publish all four assets:

```text
nova-app-<tag>.tar.gz
nova-app-<tag>.tar.gz.sha256
nova-app-<tag>.tar.gz.manifest.json
nova-app-<tag>.tar.gz.manifest.json.sig
```

The signed JSON contains exactly schema 1, release tag, archive basename, byte
count (1–256 MiB), and lowercase SHA-256 digest. The detached signature is
OpenSSL RSA/SHA-256 (PKCS#1 v1.5). Accepted trust roots are regular, non-symlink,
not group/world-writable RSA public PEMs of 3072–8192 bits in
`/usr/share/nova/update-keys/*.pem`, at most eight keys. This root-owned path is
read-only to the service and not writable by the daily user.

Check verifies the bounded manifest/signature against those pinned keys before
offering an update. Apply fetches/verifies them again, pins the confirmed tag,
checks numeric version precedence, downloads a bounded archive, then checks its
exact size/digest and sidecar checksum. Changing the archive, signed tag/name,
manifest bytes, signature, or signer fails before publishing. Unsigned old
bridges are not a fallback: frontend and service now require protocol v2.

Keys and algorithms are never chosen by release/browser-supplied paths or URLs.
A public key attached to a GitHub release is **not** trusted automatically.
The network/GitHub account transports assets, while the provisioned signing key
is the additional content-authentication boundary. A compromised trusted signer
can still publish harmful same-origin interface code: signatures do not make
publisher code intrinsically safe or defend against root/XSS in the current UI.
There is no independent timestamp/expiry/revocation server or hardware monotonic
counter. Numeric downgrade refusal does not provide an entire secure-boot chain.
The ISO itself is not signed by this interface-update implementation.

## Owner-controlled initial key setup

Perform this separately on a trusted machine, **not in this repository or chat**.
The commands below are documentation, not actions executed by the coding agent.
Use secure offline custody or a dedicated signing system according to your
release policy. For a basic external key pair:

```sh
umask 077
mkdir -p "$HOME/nova-release-keys"
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 \
  -out "$HOME/nova-release-keys/release-private.pem"
openssl pkey -in "$HOME/nova-release-keys/release-private.pem" -pubout \
  -out "$HOME/nova-release-keys/release-public.pem"
```

- Keep the **private** file outside the repository, backups/artifacts intended
  for distribution, ISO and browser. Never paste it into chat, logs or an issue.
- Review the **public** key/fingerprint via a separately trusted channel. Copy
  only that public PEM into `bootable/rootfs/usr/share/nova/update-keys/`, e.g.
  `release-2026.pem`, root-owned mode 0644 in the built image. Public keys may be
  version-controlled; private keys must never be.
- A maintainer configures the GitHub Actions encrypted repository secret named
  `NOVA_UPDATE_SIGNING_KEY` with the private PEM through a trusted GitHub/gh
  administrative channel. Do not send credentials or private material to the
  coding agent. No secret value is needed in any source file or command argv.
- Protect release tags/workflows and secret access. A signing secret accessible
  to an attacker-controlled workflow is not protected simply by encryption at
  rest. Offline signing is stronger if CI compromise is in the threat model.

For offline signing of an already prepared stable-tag archive:

```sh
python3 tools/sign-nova-update.py --tag nova-os-v1.2.3 \
  --archive /path/to/nova-app-nova-os-v1.2.3.tar.gz --output-dir /path/to/release \
  --key-file "$HOME/nova-release-keys/release-private.pem"
```

The default public-key directory is the one destined for the image. The signer
verifies its output with the same policy as the updater before publishing the
manifest/signature/checksum. A wrong signing key or missing trust root fails.
The Actions secret is removed from child-process environments and written only
to a mode-0600 temporary file, deleted on normal exit/error. Process memory,
runner compromise, backups, SIGKILL/power-loss temp remnants and encrypted key
management are separate operational responsibilities; no guaranteed zeroization
or unattended passphrase/HSM handling is claimed.

### Rotation / revocation

Trust-key updates are **system/image provisioning**, not interface updates.
For planned rotation provision images/systems with both old A and new B public
keys through an independently trusted maintenance path, then sign releases
with B. Remove/revoke A via that trusted system maintenance path afterwards.
Older images with only A cannot magically trust B through an untrusted download.
A compromised key requires a trusted recovery/reprovisioning plan; there is no
remote automatic revocation service in this iteration.

## Journalled swap protocol

State is stored outside the served tree, in root-owned `/opt` metadata:

- `/opt/.nova-update.lock`: shared exclusive lock for CLI apply/recover.
- `/opt/.nova-update-transaction.json`: private mode-0600 transaction journal.
- `/opt/.nova-update-<random>/`: private same-filesystem staging/recovery area.
- `/opt/nova.previous`: previous interface directory after a successful update.
- `/opt/.nova-previous.json`: previous version and directory identity for an
  administrator's inspection, not an executable repair instruction.

The authoritative version marker is `/etc/nova/interface-version` (atomic
replacement needs a writable directory). `/etc/nova-os-version` is a compatibility
symlink. The sandbox allows `/opt` and `/etc/nova` writes, **not all of `/etc`**.
Old images need both the new location/symlink and service configuration provisioned.

After verification/extraction, files and directories are fsynced. Before any
live directory is moved, an atomic/fsynced journal records the old/new root
identities, versions and a validated staging basename. Then:

1. Remove the previous older backup while the current tree is still intact.
2. Rename current → previous, fsync parent.
3. Rename staging → current, fsync parent.
4. Atomically write/fsync the new version marker and previous-version metadata.
5. Remove/fsync the journal: **this is the commit boundary**.

Until that boundary, recovery conservatively restores the **old directory and
old version**, even when the new directory/version are already present. After
commit, recovery leaves the new version in place. Renames are not a single
atomic exchange, so a short missing-root window is possible during a live swap.
A prior older backup may be removed during an aborted update; it is not a
multi-generation retention system. Unjournalled temp areas can remain if killed
before journalling or after commit; no indiscriminate cleanup deletes unknown data.

On boot, `nova-update-recovery.service` runs `nova-update --recover` before nginx
and the update bridge. nginx requires that recovery unit. A malformed/unsafe
journal, unexpected directory identity, missing work area or failed restore
fails closed and preserves evidence; it does not delete an unknown directory or
announce successful rollback. A failed update may require an administrator to
run recovery or reboot before further checks can proceed.

Directory identity uses device/inode pairs. This depends on filesystem/inode
stability and successful fsync semantics, especially across live overlay/persistent
mounts. Those semantics still require image/hardware tests. Disks/controllers
that lie about durable writes, corruption, stolen/missing drives, bind/mount
changes and repeated failures may require manual restoration. No claim of
proof against every sudden power-loss scenario is made from simulated tests.

## Administrator recovery and limits

On an installed image, use the separate administrator console, not the web
Terminal (which deliberately cannot elevate). Inspect the journal/service state
and keep an independent backup before manual maintenance. For the supported
interrupted-transaction path, while no other updater is running:

```sh
sudo systemctl stop nova-update.service nginx.service
sudo /usr/bin/python3 -I /usr/local/sbin/nova-update --recover
sudo systemctl restart nova-update-recovery.service
sudo systemctl start nova-update.service nginx.service
```

If recovery reports a directory mismatch or unsafe state, **stop** and preserve
all directories/metadata for administrator inspection. Do not delete `/opt/nova`
or edit the journal to force acceptance. There is no browser delete/rollback or
arbitrary admin-command API. A successful-update previous backup is retained,
but this iteration does not offer a one-click downgrade/rollback tool for it.

This is an **interface transaction recovery mechanism**, not a full OS A/B scheme,
filesystem snapshot, data backup, Secure Boot implementation, kernel updater,
or automatic browser-health watchdog. A correctly signed but functionally broken
interface can commit; restoring it is administrator recovery work. Personal disk
files/browser/Flatpak data need their own backup/restore path. That remains a
separate daily-use release blocker.

## Validation evidence

Tests use actual OpenSSL-generated disposable RSA keys/signatures and temporary
web roots, never production keys or `/opt`/`/etc` on the host. They cover valid,
untrusted/missing/bad keys; modified signatures/manifests/archives; schema/tag/
name/size/digest binding; unsigned and downgrade rejection; and signer-key pairing.

Interruption tests halt at journal creation, old-root move, new-root publish,
version-marker write and backup metadata write, then run recovery and check both
old content and version. They also cover post-commit no-rollback, retry after a
failed restore, and refusal to delete unknown/mismatched directories or follow
traversal-bearing journals. These simulate process interruption, **not actual
hardware power loss**. Static tests check boot ordering/provisioning. A real
signed release, actual systemd boot recovery, ISO/VM and power-loss/hardware
validation remain pending.
