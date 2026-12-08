# NOVA OS — Release checklist

A release may be tagged (`nova-os-v*`) only when **every** box below is checked. Automated items live in the `build-live-iso.yml` workflow; manual items cannot be verified from CI and must be run on real machines or a local hypervisor.

## A. Pre-tag gates (automated, must be green)

- [ ] `npm run typecheck` — clean
- [ ] `npm run lint` — 0 errors
- [ ] `npm test` — 265/265 (66 files) or better, no skipped/weakened tests
- [ ] `npm run build` + `npm run test:pwa` + `npm audit --audit-level=high` — 0 vulnerabilities
- [ ] `bash tools/test-nova-update.sh` — 8/8 PASS
- [ ] `visudo -cf` on all `bootable/rootfs/etc/sudoers.d/*` — parsed OK
- [ ] `bash -n bootable/build-iso.sh`; workflow YAML parses
- [ ] All CI jobs on the tag green: `build` (ISO built, size gate < 4 GiB, squashfs hygiene checks) and `boot-smoke` (GRUB config assert + direct-kernel live boot, no fatal markers)

## B. Signing custody (before tagging)

- [ ] `NOVA_UPDATE_SIGNING_KEY` repository secret is set (tag builds now FAIL fast without it) and the private key exists in offline escrow (password manager or encrypted offline storage)
- [ ] The private key never appears in the repo, the ISO, the logs, or the release assets — only `/etc/nova-update.pub` ships in the image
- [ ] After the release, verify: `openssl dgst -sha256 -verify <baked-pub> -signature nova-app-<tag>.tar.gz.sig nova-app-<tag>.tar.gz` → `Verified OK`

## C. Manual boot verification (NOT covered by CI)

Run in VirtualBox (enable EFI for the UEFI path) and, if available, on one 2012-era laptop:

- [ ] BIOS boot: `NOVA OS Live` entry boots to the kiosk desktop; GRUB menu visible (arrow keys, timeout)
- [ ] **Safe graphics** entry boots (`nomodeset`)
- [ ] **Serial console** entry works with an attached serial port (headless diagnosis)
- [ ] Fresh-install mode via `nova.install=1` in the installer VM **only** — ERASE confirmed, target disk is the VM's virtual disk, never a physical disk
- [ ] Installed system reboots, passes overlay checks, boots straight into NOVA; `sudo nova-update --apply` to a newer test release succeeds and `/opt/nova.previous` exists; rollback via `mv /opt/nova.previous /opt/nova` works
- [ ] Wired Ethernet: NetworkManager connection up; NOVA loads; Terminal real bash works
- [ ] Wi-Fi (if hardware with Intel/Realtek): firmware loads (`dmesg | grep -i firmware`), connection via Quick Settings succeeds — **otherwise mark the release notes "Wi-Fi firmware present, unverified"**
- [ ] Audio playback starts (PipeWire/WirePlumber) — or mark unverified
- [ ] Kiosk restart loop: kill Chromium → autostart relaunches it; nginx reload works (`systemctl reload nginx`)

### C.1 First signed release — end-to-end verification (do once, before announcement)

On a VM holding the **previous** signed image:

1. `sudo nova-update --check` on the VM → reports the new tag as latest with `signatureAvailable: true` and prints the image-pinned key fingerprint.
2. `sudo nova-update --apply` → ok; `cat /etc/nova-os-version` shows the new tag; `/opt/nova.previous` exists.
3. Compare `openssl sha256` of the baked `/etc/nova-update.pub` against the fingerprint printed in the release notes.
4. Verify the release `.sig` against the public key: `openssl dgst -sha256 -verify nova-update.pub -signature nova-app-<tag>.tar.gz.sig nova-app-<tag>.tar.gz` → `Verified OK`.
5. Simulate a broken boot: boot the VM, then (inside it) intentionally break the bundle (e.g. `mv /opt/nova/index.html /opt/nova/index.html.broken` and reboot twice) → the **update watchdog** must restore `/opt/nova.previous` automatically after the second unhealthy boot and log the rollback to `/var/log/nova-update.log`.
6. Rollback sanity after a healthy apply: `mv /opt/nova /opt/nova.bad && mv /opt/nova.previous /opt/nova && systemctl reload nginx` → NOVA loads again.

## D. Release notes must state

- ISO SHA-256 and signature verification instructions
- Wi-Fi/GPU status as tested or explicitly unverified
- Secure Boot: not supported (ISO unsigned)
- Persistence is unencrypted by default
- Update caveat: older images cannot verify signatures (≤ pre-Phase-1 images trust sha256 only)

## E. Post-tag

- [ ] Release page contains: ISO, `.sha256`, bundle `.tar.gz`, `.tar.gz.sha256`, `.tar.gz.sig`
- [ ] Test `nova-update --check` reports the new tag as latest; `--apply` works from the previous image
- [ ] If anything in B or C failed: do NOT announce; treat the tag as burned, fix, re-tag
