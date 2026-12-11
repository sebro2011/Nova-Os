# GitHub-hosted ISO boot smoke tests

This opt-in workflow boots the **existing, byte-for-byte unchanged release ISO**
under QEMU on GitHub-hosted Ubuntu runners. Release-test mode does not rebuild or
publish an image. Fresh-build mode (`test_after_build=true` in the build workflow)
first creates an unpublished test image, then tests the same-run artifact with its
recorded digest; see [the Firefox kiosk policy guide](firefox-kiosk-policy.md).
Neither mode moves a release tag, runs the installer, attaches a hard disk or
exposes a remote desktop.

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

## First release test: v2.0.0

- Boot run: https://github.com/sebro2011/Nova-Os/actions/runs/48734014684
- Workflow source: `eef8a526fb6902c7b64d8fb774a825191d13f855`.
- ISO digest: `b82949c0736c536f268a608ece048ef31cfcea7e92228c88f3eaa448b51fef13`.
- **BIOS and UEFI: failed desktop readiness after 600 seconds**, both using KVM.
- The final two VGA OCR captures in each job read **Welcome to Firefox**, Terms
  of Use and Privacy Notice instead of the NOVA desktop. Evidence indicates that
  the graphical session reaches Firefox but its first-run screen blocks the kiosk.
  This is not a successful NOVA desktop boot and not a kernel-boot failure claim.
- Both jobs uploaded screenshots and diagnostics. Build/publish was skipped;
  no release asset or tag was changed. At the time of this initial test, no
  Firefox-policy fix or replacement ISO had been made.
- Artifact download hosts are inaccessible from the development sandbox, so a
  separate read-only diagnostic run recovered `result.json` and the last two OCR
  texts via GitHub check annotations:
  https://github.com/sebro2011/Nova-Os/actions/runs/48735665264 .
  Screenshots themselves remain in the original run artifacts; they were not
  visually inspected in the sandbox.

To inspect existing evidence without booting again:

```sh
gh workflow run build-live-iso.yml --ref arena/ef0ac968-nova-os \
  -f boot_diagnostics_run=48734014684
```

This mode only downloads the selected run's `nova-boot-*` artifacts on a runner
and exposes compact result/OCR text in check annotations. Build and boot jobs are
skipped. It does not post commit comments, expose a desktop, or publish assets.

## Fixed test image

The Firefox policy fix was subsequently built and tested in
https://github.com/sebro2011/Nova-Os/actions/runs/48738117113 . **BIOS and UEFI
both passed** desktop OCR at 60/90 seconds with the same new ISO digest
`491f9ab13ad4a9594293b7592ef761819217375777b564669abb5bef4e41a0e2`.
The final run succeeded on attempt 2 after retrying a pre-boot UEFI tooling-install
failure; the already built ISO was reused. See [the policy guide](firefox-kiosk-policy.md#observed-fixed-image-result)
for exact source, artifacts, failed preliminary build and validation limits.
That run tested an unpublished artifact. The fix was later merged and
[v2.0.1](https://github.com/sebro2011/Nova-Os/releases/tag/v2.0.1) publicly released
as an unsigned experimental prerelease. Its exact merged image passed BIOS and
UEFI smoke tests in [run 48744207488](https://github.com/sebro2011/Nova-Os/actions/runs/48744207488).
Public v2.0.0 still has the original ISO. These live-image checks do not establish
installer or installed-system behavior; see [the disposable disk test](installed-system-testing.md).

## Still not covered

Installer/disk actions, installed-system boot, updates/recovery, networking/Wi-Fi,
audio, hardware GPU drivers, power management, screen locking, service/API health,
persistence, security auditing and actual BIOS/UEFI hardware compatibility require
separate authorized tests. The release remains experimental and unsigned.
