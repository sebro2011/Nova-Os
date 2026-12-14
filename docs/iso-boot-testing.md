# ISO boot and installation testing

NOVA OS is a KDE Plasma PC image. The installer-acceptance workflow uses a fresh ISO and a disposable 24 GiB qcow2 disk for each firmware run. BIOS and UEFI are tested separately; the VM receives no host block devices and no network.

## Optical boot checks

A boot test checks that the built ISO reaches its live desktop in BIOS and UEFI. It does not install the system or certify physical hardware.

## Disposable installation checks

The install harness verifies the exact ISO digest/provenance, confirms installer selection of the one disposable target disk, and requires the installer to complete. It then checks installed account login, KDE session visibility, an unprivileged file create, password-authenticated administrator reboot, second login, and file persistence.

Test mode is opt-in and is never a release image. The test image boots directly to the installer and emits test-only serial milestones; it must not be uploaded to a public release. Production images use the ordinary live desktop and installer GRUB menu.

## Limits

These checks cannot prove Secure Boot, real-hardware drivers, GPU acceleration, Wi-Fi/Bluetooth behavior, suspend/resume, disk encryption, dual boot, or recovery. The image should remain experimental until representative physical PCs are tested.
