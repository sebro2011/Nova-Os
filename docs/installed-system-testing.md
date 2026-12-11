# Disposable virtual-disk installer validation

The owner explicitly authorized installer → login → reboot → file-persistence
testing, **only on disposable virtual disks**. This does not authorize erasing
any user/host disk, installing on real hardware, or publishing a replacement ISO.

## Safety envelope

`tools/test-installed-iso.py` accepts an ISO, its expected digest, output evidence
directory and firmware choice. It does **not** accept an existing disk, QEMU
arguments, shares, network access or a host block-device path. After verifying
the ISO hash, it creates one new 24 GiB qcow2 in a private temporary directory.
That file is the sole writable guest disk (`/dev/vda`). UEFI also gets disposable
OVMF variables reused across boots. The script never runs sudo/parted/mkfs/mount
on the host. Guest disks, profiles, account hashes and passwords are not uploaded.
Temporary resources are removed on normal completion or Python exception; an
externally killed runner is ephemeral and the disk is not an artifact.

The real, unchanged ISO installer is driven through its visible GRUB/xterm UI
using QMP keyboard input and OCR. It must select `/dev/vda`, obtain both account
passphrases and explicitly confirm ERASE. No account helper is mocked or bypassed.
Each VM uses fresh random in-memory test passphrases; they are never stored in
workflow inputs, argv, logs or evidence. Screenshots of credential/console-entry
stages are suppressed; OCR text is redacted. Desktop/menu screenshots and bounded
non-secret diagnostics are retained for 14 days.

## Intended assertions (not success claims)

1. Real live installer completes for the sole blank `/dev/vda`.
2. A new VM launch with **no ISO attached** reaches the installed password login.
3. An incorrect daily-user password is rejected; the correct password starts NOVA.
4. The daily user writes a random marker in Documents and calls sync.
5. A separate admin logs in and runs password-authenticated `sudo reboot`.
6. QEMU exits on that reboot (`-no-reboot`). Relaunch with the same disk/OVMF,
   no ISO, and verify another password login and graphical desktop.
7. Log in on tty2 and `cat` the Documents file. The output, not the command,
   must contain the previously written marker. No marker is re-created after reboot.

The existing live-boot test is separate and remains non-destructive/no-disk.

## Run

Before this workflow is merged into main, dispatch through the existing workflow:

```sh
gh workflow run build-live-iso.yml --ref arena/ef0ac968-nova-os \
  -f installer_test_only=true -f boot_test_release=v2.0.1 \
  -f boot_test_sha256=e8abf290c19b025b084206943cfe82f7d874d47ddf820bb1965fd1e3cfcff031
```

This mode skips ISO assembly, updater signing and release publication. Separate
BIOS/UEFI jobs use read-only repository permissions. Host sudo is used only by
Actions to install QEMU/OCR packages and permit KVM access, never for target disks.

## Status

Implementation and host-side safety checks are being prepared. Actual VM result
is **pending**; the existence of this harness does not prove installed readiness.

## Limits

A pass covers one virtual disk shape and the specified workflow. It is not a
full security/sudo-policy audit, real-hardware test, encryption or Secure Boot
validation, update/power-loss recovery, arbitrary partition layouts, native-app
persistence or certification of every personal-files API. OCR can false-negative;
inspect the stage/result evidence rather than relaxing assertions to get a green job.
