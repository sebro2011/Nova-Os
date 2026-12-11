# GitHub-hosted ISO boot smoke tests

This opt-in workflow boots the **existing, byte-for-byte unchanged release ISO**
under QEMU on GitHub-hosted Ubuntu runners. It does not rebuild or publish an image,
move a release tag, run the installer, attach a hard disk or expose a remote desktop.

## Run

Until the new workflow is on the default branch, use the already registered build
workflow from the working branch:

```sh
gh workflow run build-live-iso.yml --ref arena/ef0ac968-nova-os \
  -f boot_test_only=true -f boot_test_release=v2.0.0 \
  -f boot_test_sha256=b82949c0736c536f268a608ece048ef31cfcea7e92228c88f3eaa448b51fef13
```

`boot_test_only=true` **skips the build/publishing job entirely** and calls the
read-only boot workflow at the same workflow commit. `source_ref` and
`upload_release` are unused in that mode. After merging, `boot-test-iso.yml` can be
dispatched directly with `release_tag` and `iso_sha256` inputs. Supply a trusted
expected digest; matching the downloaded checksum alone is not a signature.

## What is measured

Separate BIOS/SeaBIOS and UEFI/OVMF jobs boot the optical image, with 4 GiB RAM,
two vCPUs, standard VGA and **no network adapter or hard disk**. KVM is used when
available; otherwise QEMU falls back to software emulation (TCG). UEFI uses
writable, disposable firmware variables and unsigned OVMF: **not Secure Boot**.
The default live entry must boot without injected initramfs, command-line overrides,
password changes or changes to the release ISO.

Every 30 seconds, the host captures guest VGA and runs Tesseract OCR. A pass
requires `NOVA`, `Desktop`, and at least two of `Files`, `Terminal`, `Notes` in two
consecutive frames before a ten-minute deadline. This is visual smoke evidence
of the desktop rendering, **not a service health or interaction test**. OCR can
false-negative; inspect the screenshots if a job fails. A green job is not daily-use
or Windows/macOS parity certification.

## Evidence

Actions → run → Artifacts → `nova-boot-bios-<run-id>` / `nova-boot-uefi-<run-id>`:

- `desktop.png` on successful detection;
- timestamped guest screenshots and corresponding OCR text, including on failure;
- `result.json` with actual ISO digest, acceleration, firmware, outcome and limits;
- `qemu.log`, `command.json`, release metadata and published checksum;
- `serial.log` (may be empty: the released ISO does not enable a serial console).

Evidence is retained for 14 days. Download important evidence before expiry.
There is no guest journal/service log extraction in this first smoke test.
No actual boot result is implied by the presence of this workflow; consult the
specific Actions run and screenshots.

## Still not covered

Installer/disk actions, installed-system boot, updates/recovery, networking/Wi-Fi,
audio, hardware GPU drivers, power management, screen locking, service/API health,
persistence, security auditing and actual BIOS/UEFI hardware compatibility require
separate authorized tests. The release remains experimental and unsigned.
