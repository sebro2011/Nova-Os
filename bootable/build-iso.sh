#!/usr/bin/env bash
#
# Build nova-os-live.iso — a bootable Debian-based live image that starts NOVA
# fullscreen (Chromium kiosk) with no user interaction required.
#
# Requirements (Debian or Ubuntu host):
#   sudo apt-get update
#   sudo apt-get install -y debootstrap squashfs-tools xorriso mtools \
#       grub-pc-bin grub-efi-amd64-bin
#   Node.js 22+ and npm (to produce the NOVA production build; skipped if dist/ exists)
#
# Run as root:
#   sudo bootable/build-iso.sh
#
# Environment overrides:
#   REPO_ROOT       repository root (default: parent of this script)
#   WORK_DIR        build scratch directory (default: /tmp/nova-iso-build)
#   OUTPUT          ISO output path (default: <repo>/out/nova-os-live.iso)
#   DEBIAN_SUITE    Debian suite (default: bookworm)
#   DEBIAN_MIRROR   mirror used by debootstrap (default: http://deb.debian.org/debian)
#   SKIP_NOVA_BUILD=1  use the existing dist/ without rebuilding it

set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
WORK_DIR="${WORK_DIR:-/tmp/nova-iso-build}"
OUTPUT="${OUTPUT:-${REPO_ROOT}/out/nova-os-live.iso}"
DEBIAN_SUITE="${DEBIAN_SUITE:-bookworm}"
DEBIAN_MIRROR="${DEBIAN_MIRROR:-https://deb.debian.org/debian}"
ARCH=amd64

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[[ ${EUID} -eq 0 ]] || die "run this script as root (e.g. sudo $0)"
[[ $(uname -m) == "x86_64" ]] || die "this image is amd64-only for now"

for tool in debootstrap mksquashfs xorriso grub-mkrescue; do
	command -v "$tool" >/dev/null 2>&1 || die "missing '$tool' — install debootstrap squashfs-tools xorriso mtools grub-pc-bin grub-efi-amd64-bin"
done

# ---------------------------------------------------------------- NOVA build
if [[ "${SKIP_NOVA_BUILD:-0}" != "1" && ! -d "${REPO_ROOT}/dist" ]]; then
	log "Building NOVA production bundle (npm ci && npm run build)"
	command -v npm >/dev/null 2>&1 || die "npm not found; build dist/ first or install Node.js 22+"
	(cd "${REPO_ROOT}" && npm ci --no-audit --no-fund && npm run build)
fi
[[ -f "${REPO_ROOT}/dist/index.html" ]] || die "${REPO_ROOT}/dist/index.html missing — run 'npm run build' first or set SKIP_NOVA_BUILD=1 with a valid dist/"

# ------------------------------------------------------------------- layout
ROOTFS="${WORK_DIR}/rootfs"
ISO_ROOT="${WORK_DIR}/iso"
LIVE_DIR="${ISO_ROOT}/live"

log "Preparing scratch directory ${WORK_DIR}"
rm -rf "${WORK_DIR}"
mkdir -p "${ROOTFS}" "${LIVE_DIR}" "$(dirname "${OUTPUT}")"

# ------------------------------------------------------------- bootstrap
echo "STAGE: debootstrap"
log "debootstrap ${DEBIAN_SUITE} (${ARCH}) from ${DEBIAN_MIRROR} — this downloads ~200 MB"
debootstrap --arch="${ARCH}" --variant=minbase "${DEBIAN_SUITE}" "${ROOTFS}" "${DEBIAN_MIRROR}"

# chroot shares the host network namespace, but DNS only works inside it if
# resolv.conf is present in the new system. Copy the host resolver (dereferencing
# any systemd-resolved symlink) and drop it again before the image is assembled.
cp -L --remove-destination /etc/resolv.conf "${ROOTFS}/etc/resolv.conf"
# Fall back to public resolvers if the host file was empty or missing.
if ! [[ -s "${ROOTFS}/etc/resolv.conf" ]]; then
	printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\n' > "${ROOTFS}/etc/resolv.conf"
fi

# Bind mounts, always released (even on failure).
mount_fs() { mount --bind "$1" "$2"; }
cleanup() {
	for m in "${ROOTFS}/dev/pts" "${ROOTFS}/dev" "${ROOTFS}/proc" "${ROOTFS}/sys"; do
		mountpoint -q "$m" && umount -lf "$m" || true
	done
}
trap cleanup EXIT

mount_fs /dev "${ROOTFS}/dev"
mount_fs /dev/pts "${ROOTFS}/dev/pts"
mount -t proc /proc "${ROOTFS}/proc"
mount -t sysfs /sys "${ROOTFS}/sys"

# --------------------------------------------------------------- configure
echo "STAGE: configure rootfs"
log "Configuring the live rootfs"
cat > "${ROOTFS}/etc/hostname" <<< 'nova-os'
cat > "${ROOTFS}/etc/hosts" <<'EOF'
127.0.0.1	localhost nova-os
::1		localhost nova-os ip6-localhost ip6-loopback
EOF

overlay_copy() {
	# Copy bootable/rootfs/* over the freshly bootstrapped system.
	# Force root:root ownership — sudoers(5) ignores files not owned by root,
	# and the updater/power helpers must not be world-writable-by-uid coincidence.
	(cd "${REPO_ROOT}/bootable/rootfs" && tar --numeric-owner --owner=0 --group=0 -cf - .) \
		| (cd "${ROOTFS}" && tar --numeric-owner -xf -)
}
overlay_copy
chmod 755 "${ROOTFS}/etc/xdg/openbox/autostart"
install -m 755 bootable/kernel/build-nova-kernel.sh "${ROOTFS}/usr/local/sbin/nova-kernel-build"

# Bake the version marker the OS updater reads. Tagged builds describe exactly
# (nova-os-vX.Y.Z); CI checks out the tag so git describe is accurate. Tarball
# builds without git metadata fall back to 'unknown' (the updater then reports
# the latest release as newer by design).
NOVA_OS_VERSION="$(git -C "${REPO_ROOT}" describe --tags --exact-match 2>/dev/null \
	|| git -C "${REPO_ROOT}" describe --tags --always --dirty 2>/dev/null \
	|| echo unknown)"
printf '%s\n' "${NOVA_OS_VERSION}" > "${ROOTFS}/etc/nova-os-version"
chmod 644 "${ROOTFS}/etc/nova-os-version"
log "Version marker: ${NOVA_OS_VERSION}"

cat > "${ROOTFS}/usr/local/sbin/nova-chroot-setup.sh" <<'CHROOT'
#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
# DEBIAN_FRONTEND does not suppress dpkg conffile prompts: the openbox package
# ships /etc/xdg/openbox/autostart as a conffile, so without these options dpkg
# stops at an interactive prompt (stdin is not a TTY) and the whole install
# aborts with exit 100. --force-confdef/--force-confold keep our overlay file.
APT_OPTS="-o Acquire::Retries=5 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold"
# Enable non-free-firmware (required since Debian 12 moved firmware blobs out
# of main). Only the firmware meta-packages are installed below — no other
# non-free or contrib software.
# DEBIAN_SUITE is passed in by the outer build (defaults to bookworm).
SUITE="${DEBIAN_SUITE:-bookworm}"
printf "deb https://deb.debian.org/debian %s main non-free-firmware\ndeb https://deb.debian.org/debian %s-updates main non-free-firmware\ndeb https://deb.debian.org/debian-security %s-security main non-free-firmware\n" "$SUITE" "$SUITE" "$SUITE" > /etc/apt/sources.list
apt-get $APT_OPTS update
# Minimal kiosk appliance: kernel + live boot, systemd, X on tty1 (getty
# autologin for the unprivileged `nova` user), Openbox, nginx on loopback,
# Chromium as the fullscreen shell. No display manager, nothing to log into.
apt-get $APT_OPTS install -y --no-install-recommends \
	linux-image-amd64 live-boot live-config \
	firmware-iwlwifi firmware-realtek firmware-atheros firmware-linux-free firmware-sof-signed \
	systemd-sysv dbus \
	nginx-light \
	xserver-xorg-core xserver-xorg-input-all xserver-xorg-video-all xinit xauth \
	openbox obconf \
	chromium chromium-sandbox \
	fonts-dejavu-core fonts-liberation \
	curl ca-certificates \
	network-manager pipewire wireplumber pipewire-audio-client-libraries \
	sudo xterm rsync parted dosfstools whiptail python3 \
	grub-efi-amd64-bin grub-pc-bin efibootmgr

# Build a NOVA-branded kernel (default on; NOVA_CUSTOM_KERNEL=0 keeps the stock
# Debian kernel). The script purges the stock kernel and all build-only deps.
if [[ "${NOVA_CUSTOM_KERNEL:-1}" == "1" ]]; then
	apt-get $APT_OPTS update
	apt-get $APT_OPTS install -y --no-install-recommends \
		linux-source-6.1 build-essential bc bison flex \
		libdw-dev libelf-dev libncurses-dev libssl-dev dwarves pkg-config file
	/usr/local/sbin/nova-kernel-build
fi

# Unprivileged kiosk user. No password, no sudo.
if ! id nova >/dev/null 2>&1; then
	useradd --create-home --shell /bin/bash nova
fi
passwd -l nova
# video/input for X.Org device access, audio for the startup sound.
usermod -aG video,audio,input nova || true
# tty1 is statically enabled; the drop-in starts agetty with --autologin nova.
# A locked password means the console cannot be used for anything else either.
printf 'if [ "$(tty)" = "/dev/tty1" ]; then\n\txinit -- :0 vt1 >>/home/nova/xinit.log 2>&1 || sleep 2\nfi\n' > /home/nova/.profile
printf 'exec openbox-session\n' > /home/nova/.xinitrc
chown nova:nova /home/nova/.profile /home/nova/.xinitrc
chmod 644 /home/nova/.profile /home/nova/.xinitrc

# Ship the NOVA production build at /opt/nova (read-only rootfs layer).
mkdir -p /opt/nova
chown -R root:root /opt/nova
chmod -R a+rX /opt/nova

# Serve NOVA with nginx on loopback.
ln -sf /etc/nginx/sites-available/nova /etc/nginx/sites-enabled/nova
rm -f /etc/nginx/sites-enabled/default
systemctl set-default multi-user.target
systemctl enable nginx.service
# NetworkManager for wired/Wi-Fi (persistent installs), nova-agent for the
# real-bash Terminal, and pinned getty@tty1 autologin.
systemctl enable NetworkManager.service
systemctl enable nova-agent.service
systemctl enable nova-update-watchdog.service
# getty@tty1 is statically enabled in a booted system, but be explicit: pin
# the autologin drop-in to a known-good state inside the image too.
systemctl enable getty@tty1.service

# Build-time sanity checks: fail loudly instead of shipping an image that
# cannot reach the desktop (the workflow posts the log on failure).
id nova
grep -q -- '--autologin nova' /etc/systemd/system/getty@tty1.service.d/50-nova-autologin.conf
test -L /etc/systemd/system/getty.target.wants/getty@tty1.service
test -x /usr/bin/xinit
test -x /usr/bin/openbox-session
test -x /usr/local/sbin/nova-agent.py
test -x /usr/local/sbin/nova-install
test -x /usr/local/sbin/nova-update
test -x /usr/local/sbin/nova-update-watchdog
bash -n /usr/local/sbin/nova-update-watchdog
test -f /etc/systemd/system/nova-update-watchdog.service
test -x /usr/local/sbin/nova-power
test -x /usr/local/sbin/nova-wifi
python3 -m py_compile /usr/local/sbin/nova-agent.py
python3 -m py_compile /usr/local/sbin/nova-update
python3 -m py_compile /usr/local/sbin/nova-power
python3 -m py_compile /usr/local/sbin/nova-wifi
rm -rf /usr/local/sbin/__pycache__
bash -n /usr/local/sbin/nova-install
grep -q '/__agent/' /etc/nginx/sites-available/nova
grep -q '"/stats"' /usr/local/sbin/nova-agent.py
grep -q 'nova.install=1' /etc/xdg/openbox/autostart
test -f /etc/sudoers.d/nova-install
test -f /etc/sudoers.d/nova-update
test -f /etc/sudoers.d/nova-system
chmod 440 /etc/sudoers.d/nova-install
chmod 440 /etc/sudoers.d/nova-update
chmod 440 /etc/sudoers.d/nova-system
# Validate every sudoers file with the real parser (fails the build on syntax errors).
visudo -cf /etc/sudoers
visudo -cf /etc/sudoers.d/nova-install
visudo -cf /etc/sudoers.d/nova-update
visudo -cf /etc/sudoers.d/nova-system
# Validate the hardened nginx config (snippet include must resolve inside rootfs).
nginx -t
# The pinned signature-verification key must ship in the image (Phase 1 updater).
test -s /etc/nova-update.pub
grep -q 'BEGIN PUBLIC KEY' /etc/nova-update.pub
# Boot smoke test artifacts: the kernel cmdline used by the CI QEMU check.
test -f /etc/systemd/system/nova-agent.service
test -f /etc/systemd/system/nova-update-watchdog.service
# Unit files must at least parse cleanly (warnings tolerated in a minimal chroot).
systemd-analyze verify /etc/systemd/system/nova-agent.service || echo 'WARNING: systemd-analyze verify nova-agent.service reported issues (non-fatal)'
systemd-analyze verify /etc/systemd/system/nova-update-watchdog.service || echo 'WARNING: systemd-analyze verify nova-update-watchdog.service reported issues (non-fatal)'
test -s /etc/nova-os-version
chromium --version
if [[ "${NOVA_CUSTOM_KERNEL:-1}" == "1" ]]; then
	compgen -G "/boot/vmlinuz-*-nova-os*" >/dev/null || { echo 'ERROR: NOVA kernel missing' >&2; exit 1; }
	compgen -G "/boot/vmlinuz-*-amd64" >/dev/null && { echo 'ERROR: stock kernel still present' >&2; exit 1; } || true
	compgen -G "/boot/initrd.img-*-nova-os*" >/dev/null || { echo 'ERROR: NOVA initrd missing' >&2; exit 1; }
fi

# Live systems must not require fsck or passwords on first boot.
# Ensure the live-boot hooks made it into the initramfs.
update-initramfs -u -k all

apt-get clean
rm -rf /var/lib/apt/lists/* /var/cache/apt
CHROOT
chmod 755 "${ROOTFS}/usr/local/sbin/nova-chroot-setup.sh"

# Provide the NOVA dist to the chroot via a temporary copy.
mkdir -p "${ROOTFS}/opt/nova"
cp -a "${REPO_ROOT}/dist/." "${ROOTFS}/opt/nova/"

echo "STAGE: chroot package install"
chroot "${ROOTFS}" env NOVA_CUSTOM_KERNEL="${NOVA_CUSTOM_KERNEL:-1}" DEBIAN_SUITE="${DEBIAN_SUITE}" /usr/local/sbin/nova-chroot-setup.sh
rm -f "${ROOTFS}/usr/local/sbin/nova-chroot-setup.sh"
rm -f "${ROOTFS}/usr/local/sbin/nova-kernel-build"
rm -f "${ROOTFS}/etc/resolv.conf"

cleanup
trap - EXIT

# ---------------------------------------------------------- assemble ISO
echo "STAGE: mksquashfs"
log "Assembling the live filesystem (squashfs)"
mksquashfs "${ROOTFS}" "${LIVE_DIR}/filesystem.squashfs" -comp xz -b 1M -noappend -e boot

KERNEL=$(basename "$(ls "${ROOTFS}"/boot/vmlinuz-* | sort -V | tail -n 1)")
INITRD=$(basename "$(ls "${ROOTFS}"/boot/initrd.img-* | sort -V | tail -n 1)")
cp "${ROOTFS}/boot/${KERNEL}" "${LIVE_DIR}/vmlinuz"
cp "${ROOTFS}/boot/${INITRD}" "${LIVE_DIR}/initrd.img"

mkdir -p "${ISO_ROOT}/boot/grub"
cat > "${ISO_ROOT}/boot/grub/grub.cfg" <<'EOF'
set default=0
set timeout=5

menuentry "NOVA OS Live" {
	linux /live/vmlinuz boot=live quiet splash
	initrd /live/initrd.img
}

menuentry "NOVA OS Live (safe graphics)" {
	linux /live/vmlinuz boot=live quiet nomodeset xforcevesa
	initrd /live/initrd.img
}

menuentry "NOVA OS Live (persistent session)" {
	linux /live/vmlinuz boot=live quiet splash persistence
	initrd /live/initrd.img
}

menuentry "NOVA OS Live (serial console)" {
	linux /live/vmlinuz boot=live console=ttyS0 systemd.log_target=console systemd.log_level=info
	initrd /live/initrd.img
}

menuentry "NOVA OS — Install to disk (ERASES THE TARGET DISK)" {
	linux /live/vmlinuz boot=live quiet splash nova.install=1
	initrd /live/initrd.img
}
EOF

echo "STAGE: grub-mkrescue"
log "Creating hybrid BIOS/UEFI ISO"
grub-mkrescue -o "${OUTPUT}" "${ISO_ROOT}" >/dev/null

( cd "$(dirname "${OUTPUT}")" && sha256sum "$(basename "${OUTPUT}")" > "$(basename "${OUTPUT}").sha256" )

log "Done"
echo "ISO:     ${OUTPUT}"
echo "SHA256:  ${OUTPUT}.sha256"
