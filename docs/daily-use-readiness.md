# NOVA OS PC edition: readiness checklist

**Status: experimental.** NOVA OS is now being built as a conventional Ubuntu-based PC system with KDE Plasma. The previous browser-desktop implementation and its readiness evidence do not validate the new KDE image.

## Required release checks

| Area | Current acceptance target | Notes |
| --- | --- | --- |
| Image build | Fresh ISO builds from source on Ubuntu 24.04 | Includes the `linux-generic` kernel and Plasma packages. |
| Boot | Optical boot in BIOS and UEFI | Disposable QEMU coverage only. |
| Installer | Erase-confirmed install to a fresh qcow2 disk | Never expose host block devices to test VMs. |
| Accounts | Password-protected KDE sign-in; separate administrator | Live-only autologin and installer sudo grant must not survive installation. |
| Desktop | Plasma session, network settings, audio, core apps | Verify actual packaged image, not source configuration alone. |
| Updates | Discover/PackageKit and Ubuntu package sources | Validate package operations and restart behavior on the installed image. |
| Hardware | Graphics, Wi-Fi, Bluetooth, audio, suspend/resume, storage | Physical hardware coverage remains outstanding. |
| Security/recovery | Disk encryption, Secure Boot, dual boot, restore procedure | Out of scope for the current installer; document before recommending for daily use. |

## Latest automated evidence (2026-12-16)

- **Production ISO build and optical boot:** [run 49772349616](https://github.com/sebro2011/Nova-Os/actions/runs/49772349616) built the ISO successfully (SHA-256 `c03edbc0742acd48b345a598af6c1004d05e12b02130f2614abb219efd0992be`). Its BIOS and UEFI optical-boot jobs both passed the live-desktop smoke check. This verifies a disposable QEMU boot, not the installed system or physical PCs.
- **Installer acceptance:** installer-only image [run 49777854863](https://github.com/sebro2011/Nova-Os/actions/runs/49777854863) built successfully and reported installation plus daily-account login in BIOS and UEFI. It did **not** pass the complete acceptance test: KDE desktop recognition, administrator-authenticated reboot, and persistence were not established. Repeat runs [49782632876](https://github.com/sebro2011/Nova-Os/actions/runs/49782632876) and [49784800409](https://github.com/sebro2011/Nova-Os/actions/runs/49784800409) also failed during VM login/desktop/file-marker checks. Treat the install path as **not yet accepted**.
- **Software updates:** not tested. The installer VM intentionally uses `-nic none`, so it cannot reach Ubuntu package repositories. A separate network-enabled, disposable-VM update test is required; do not treat this as a pass.
- **Physical hardware:** not tested. No physical PC or Live USB validation was available in this automated run.
- **Secure Boot, LUKS, and dual boot:** not implemented or tested; these remain explicitly out of scope rather than assumed capabilities.

The VM installer evidence and failure diagnostics are available as run artifacts for the runs above. The production ISO boot pass must not be interpreted as install/update/hardware certification.

## Current release boundary

Do not describe NOVA OS as a daily-use-certified replacement for Windows or macOS until the required build and VM checks pass and representative physical hardware is tested. VM success cannot predict firmware, GPU, Wi-Fi, audio, suspend, or peripheral compatibility on every PC.

Installation destroys the selected disk. Users must back up their data and understand the installer prompts before proceeding.
