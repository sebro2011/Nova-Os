#!/usr/bin/env bash
#
# Build nova-os-live.iso — a bootable Ubuntu-based live image that starts NOVA
# fullscreen (Firefox kiosk) with no user interaction required.
#
# Requirements (Ubuntu 24.04 host recommended):
#   sudo apt-get update
#   sudo apt-get install -y debootstrap squashfs-tools xorriso mtools \
#       grub-pc-bin grub-efi-amd64-bin ubuntu-keyring ca-certificates
#   Node.js 22+ and npm (to produce the NOVA production build; skipped if dist/ exists)
#
# Run as root:
#   sudo bootable/build-iso.sh
#
# Environment overrides:
#   REPO_ROOT       repository root (default: parent of this script)
#   WORK_DIR        empty build scratch directory (default: a fresh /tmp/nova-iso-build.XXXXXX)
#   OUTPUT          ISO output path (default: <repo>/out/nova-os-live.iso)
#   UBUNTU_SUITE    Ubuntu suite (supported: noble / 24.04 LTS)
#   UBUNTU_MIRROR   Ubuntu archive mirror (default: https://archive.ubuntu.com/ubuntu)
#   UBUNTU_SECURITY_MIRROR security pocket mirror
#   UBUNTU_KEYRING  host Ubuntu archive keyring path
#   SKIP_NOVA_BUILD=1  use the existing dist/ without rebuilding it

set -euo pipefail

REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
WORK_DIR="${WORK_DIR:-$(mktemp -d /tmp/nova-iso-build.XXXXXX)}"
OUTPUT="${OUTPUT:-${REPO_ROOT}/out/nova-os-live.iso}"
source "${REPO_ROOT}/bootable/lib/ubuntu-config.sh"
nova_ubuntu_config
UBUNTU_KEYRING="${UBUNTU_KEYRING:-/usr/share/keyrings/ubuntu-archive-keyring.gpg}"
ARCH=amd64

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[[ ${EUID} -eq 0 ]] || die "run this script as root (e.g. sudo $0)"
[[ $(uname -m) == "x86_64" ]] || die "this image is amd64-only for now"
[[ "${NOVA_INSTALLER_TEST_DEFAULT:-0}" == 0 || "${NOVA_INSTALLER_TEST_DEFAULT:-0}" == 1 ]] || die "NOVA_INSTALLER_TEST_DEFAULT must be 0 or 1"

[[ -z "${DEBIAN_SUITE:-}${DEBIAN_MIRROR:-}" ]] || die "DEBIAN_* overrides are no longer supported; use UBUNTU_*"
[[ "${NOVA_CUSTOM_KERNEL:-0}" == 0 ]] || die "NOVA now uses Ubuntu's maintained linux-generic kernel; remove NOVA_CUSTOM_KERNEL"
[[ -r "$UBUNTU_KEYRING" ]] || die "Ubuntu archive keyring missing; install ubuntu-keyring"

for tool in debootstrap mksquashfs xorriso grub-mkrescue mountpoint; do
	command -v "$tool" >/dev/null 2>&1 || die "missing '$tool' — install debootstrap squashfs-tools xorriso mtools grub-pc-bin grub-efi-amd64-bin ubuntu-keyring ca-certificates"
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
# Never delete a caller-supplied path. Refuse nonempty scratch directories.
mkdir -p "${WORK_DIR}"
[[ -z "$(find "${WORK_DIR}" -mindepth 1 -maxdepth 1 -print -quit)" ]] || die "WORK_DIR must be empty: ${WORK_DIR}"
mkdir -p "${ROOTFS}" "${LIVE_DIR}" "$(dirname "${OUTPUT}")"

# ------------------------------------------------------------- bootstrap
echo "STAGE: debootstrap"
log "debootstrap ${UBUNTU_SUITE} (${ARCH}) from ${UBUNTU_MIRROR} — this downloads ~200 MB"
debootstrap --arch="${ARCH}" --variant=minbase --components=main,restricted,universe,multiverse \
    --keyring="${UBUNTU_KEYRING}" --include=ca-certificates,ubuntu-keyring "${UBUNTU_SUITE}" "${ROOTFS}" "${UBUNTU_MIRROR}"

# Enable Ubuntu updates/security explicitly; debootstrap only configures the base pocket.
rm -f "${ROOTFS}/etc/apt/sources.list.d/ubuntu.sources"
nova_ubuntu_sources > "${ROOTFS}/etc/apt/sources.list"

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
	# Copy bootable/rootfs/* over the freshly bootstrapped system. Never import
	# checkout ownership: all files in a GitHub workspace may belong to the
	# runner UID, which is not a meaningful owner inside the installed OS.
	(cd "${REPO_ROOT}/bootable/rootfs" && tar -cf - .) | (cd "${ROOTFS}" && tar --no-same-owner -xf -)
}
# Read-only preflight: never copy a misplaced private/malformed key into an ISO.
# Empty development trust is allowed, but signed release publishing fails closed.
NOVA_UPDATE_KEY_DIR="${REPO_ROOT}/bootable/rootfs/usr/share/nova/update-keys" \
    python3 -I "${REPO_ROOT}/bootable/rootfs/usr/local/sbin/nova-update" --validate-keys
overlay_copy
# sudo rejects included policy files unless both the directory and files are
# root-owned. Explicitly set this security boundary even though overlay_copy
# also prevents checkout UID metadata from entering the image.
chown root:root "${ROOTFS}/etc/sudoers.d"
chmod 0755 "${ROOTFS}/etc/sudoers.d"
for rule in nova-install nova-update nova-system; do
	test -f "${ROOTFS}/etc/sudoers.d/${rule}"
	chown root:root "${ROOTFS}/etc/sudoers.d/${rule}"
	chmod 0440 "${ROOTFS}/etc/sudoers.d/${rule}"
done
chmod 755 "${ROOTFS}/etc/xdg/openbox/autostart"
# Prevent package postinsts starting host-visible services during chroot builds.
printf '#!/bin/sh\nexit 101\n' > "${ROOTFS}/usr/sbin/policy-rc.d"
chmod 755 "${ROOTFS}/usr/sbin/policy-rc.d"

# Bake the version marker the OS updater reads. Tagged builds describe exactly
# (nova-os-vX.Y.Z); CI checks out the tag so git describe is accurate. Tarball
# builds without git metadata fall back to 'unknown'. Automatic interface
# updates refuse non-release/unknown versions rather than guessing precedence.
NOVA_OS_VERSION="$(git -C "${REPO_ROOT}" describe --tags --exact-match 2>/dev/null \
	|| git -C "${REPO_ROOT}" describe --tags --always --dirty 2>/dev/null \
	|| echo unknown)"
install -d -m 755 "${ROOTFS}/etc/nova"
printf '%s\n' "${NOVA_OS_VERSION}" > "${ROOTFS}/etc/nova/interface-version"
chmod 644 "${ROOTFS}/etc/nova/interface-version"
ln -sfn /etc/nova/interface-version "${ROOTFS}/etc/nova-os-version"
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
cp -L /etc/resolv.conf /tmp/nova-build-resolv.conf
apt-get $APT_OPTS update
# Minimal kiosk appliance: kernel + live boot, systemd, X on tty1 (getty
# autologin for the unprivileged `nova` user), Openbox, nginx on loopback,
# Firefox as the fullscreen shell. No display manager, nothing to log into.
apt-get $APT_OPTS install -y --no-install-recommends \
	linux-generic linux-firmware live-boot live-config initramfs-tools \
	systemd-sysv systemd-resolved apparmor dbus dbus-x11 \
	nginx-light \
	xserver-xorg-core xserver-xorg-input-all xserver-xorg-video-all xinit xauth \
	openbox obconf flatpak xdg-utils xdg-desktop-portal xdg-desktop-portal-gtk \
	fonts-dejavu-core fonts-liberation \
	curl ca-certificates gnupg \
	network-manager pipewire-audio wireplumber \
	sudo xterm rsync parted dosfstools whiptail python3 python3-dbus policykit-1 openssl \
	grub2-common grub-efi-amd64-bin grub-pc-bin efibootmgr

# systemd-resolved's postinst may replace resolv.conf with a /run symlink.
# Services cannot start in this chroot, so restore working build-time DNS.
cp -L --remove-destination /tmp/nova-build-resolv.conf /etc/resolv.conf
rm /tmp/nova-build-resolv.conf

# Ubuntu Chromium/Firefox packages redirect to Snap. Use Mozilla's signed
# native Firefox .deb instead: no Snap daemon, PPA, or Debian mixing required.
install -d -m 755 /etc/apt/keyrings
curl --fail --show-error --silent --location --proto '=https' --tlsv1.2 \
    https://packages.mozilla.org/apt/repo-signing-key.gpg -o /tmp/mozilla-key.asc
MOZILLA_FINGERPRINT="$(gpg --batch --show-keys --with-colons /tmp/mozilla-key.asc | awk -F: '$1 == "fpr" {print $10; exit}')"
[[ "$MOZILLA_FINGERPRINT" == 35BAA0B33E9EB396F59CA838C0BA5CE6DC6315A3 ]] || { echo 'Mozilla signing key fingerprint mismatch' >&2; exit 1; }
gpg --batch --dearmor -o /etc/apt/keyrings/packages.mozilla.org.gpg /tmp/mozilla-key.asc
chmod 644 /etc/apt/keyrings/packages.mozilla.org.gpg
rm /tmp/mozilla-key.asc
printf 'deb [signed-by=/etc/apt/keyrings/packages.mozilla.org.gpg] https://packages.mozilla.org/apt mozilla main\n' > /etc/apt/sources.list.d/mozilla.list
cat > /etc/apt/preferences.d/mozilla <<'PIN'
Package: firefox*
Pin: origin packages.mozilla.org
Pin-Priority: 1000
PIN
apt-get $APT_OPTS update
apt-get $APT_OPTS install -y --no-install-recommends firefox
# Ensure this is the native package, not Ubuntu's Snap transition package.
dpkg-query -W -f='${Version}\n' firefox | grep -qv snap

# Unprivileged kiosk user. No password, no sudo.
if ! id nova >/dev/null 2>&1; then
	useradd --create-home --shell /bin/bash nova
fi
passwd -l nova
# Fixed personal roots for the scoped, Firefox-compatible file service.
install -d -m 700 -o nova -g nova /home/nova/{Documents,Downloads,Desktop,Pictures,Music,Videos}
# video/input for X.Org device access, audio for the startup sound.
usermod -aG video,audio,input nova || true
# tty1 is statically enabled; the drop-in starts agetty with --autologin nova.
# A locked password means the console cannot be used for anything else either.
printf 'if [ "$(tty)" = "/dev/tty1" ]; then\n\txinit -- :0 vt1 >>/home/nova/xinit.log 2>&1 || sleep 2\nfi\n' > /home/nova/.profile
printf 'export XDG_CURRENT_DESKTOP=Openbox\nexport XDG_SESSION_DESKTOP=openbox\nexec dbus-run-session -- openbox-session\n' > /home/nova/.xinitrc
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
systemctl enable NetworkManager.service systemd-resolved.service apparmor.service
systemctl enable nova-agent.service nova-files.service nova-update-recovery.service nova-update.service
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
test -x /usr/local/sbin/nova-files.py
python3 -m py_compile /usr/local/sbin/nova-files.py
test -x /usr/local/sbin/nova-agent.py
test -x /usr/local/sbin/nova-desktop-controls.py
python3 -m py_compile /usr/local/sbin/nova-desktop-controls.py
test -x /usr/local/sbin/nova-native-apps.py
python3 -m py_compile /usr/local/sbin/nova-native-apps.py
python3 -m json.tool /usr/share/nova/native-apps.json >/dev/null
test -x /usr/bin/flatpak
test -x /usr/bin/dbus-run-session
test -x /usr/local/sbin/nova-install
command -v grub-install >/dev/null 2>&1 || { echo 'ERROR: grub-install missing (expected from grub2-common)' >&2; exit 1; }
test -x /usr/local/sbin/nova-account-setup
python3 -m py_compile /usr/local/sbin/nova-account-setup
test -x /usr/local/sbin/nova-update
test -x /usr/local/sbin/nova-update-service.py
python3 -m py_compile /usr/local/sbin/nova-update-service.py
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
test "$(stat -c '%U:%G:%a' /etc/sudoers.d)" = root:root:755
for rule in nova-install nova-update nova-system; do
	test "$(stat -c '%U:%G:%a' "/etc/sudoers.d/${rule}")" = root:root:440
done
test -s /etc/nova-os-version
firefox --version
compgen -G "/boot/vmlinuz-*-generic" >/dev/null || { echo 'ERROR: Ubuntu generic kernel missing' >&2; exit 1; }
test -f /usr/lib/firefox/distribution/policies.json
# Validate the installed package did not replace the managed kiosk policy.
python3 -c 'import json; p=json.load(open("/usr/lib/firefox/distribution/policies.json"))["policies"]; assert p["SkipTermsOfUse"] is True and p["UserMessaging"]["SkipOnboarding"] is True'
nginx -t
visudo -cf /etc/sudoers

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
chroot "${ROOTFS}" /usr/local/sbin/nova-chroot-setup.sh
rm -f "${ROOTFS}/usr/local/sbin/nova-chroot-setup.sh"
rm -f "${ROOTFS}/usr/sbin/policy-rc.d"
rm -f "${ROOTFS}/etc/resolv.conf"
ln -s /run/systemd/resolve/stub-resolv.conf "${ROOTFS}/etc/resolv.conf"
# Keep Ubuntu's upstream /usr/lib/os-release; override only the derivative identity.
rm -f "${ROOTFS}/etc/os-release"
nova_os_release > "${ROOTFS}/etc/os-release"
printf 'NOVA OS (Ubuntu 24.04 LTS) \\n \\l\n' > "${ROOTFS}/etc/issue"
# Each booted machine must acquire its own identity and entropy.
truncate -s 0 "${ROOTFS}/etc/machine-id"
rm -f "${ROOTFS}/var/lib/dbus/machine-id" "${ROOTFS}/var/lib/systemd/random-seed"
chroot "${ROOTFS}" dpkg-query -W -f='${Package} ${Version}\n' > "${OUTPUT}.manifest"

cleanup
trap - EXIT

# ---------------------------------------------------------- assemble ISO
echo "STAGE: mksquashfs"
log "Assembling the live filesystem (squashfs)"
# Keep /boot in the rootfs too: the disk installer copies its kernel/initrd from there.
mksquashfs "${ROOTFS}" "${LIVE_DIR}/filesystem.squashfs" -comp xz -b 1M -noappend

KERNEL=$(basename "$(ls "${ROOTFS}"/boot/vmlinuz-* | sort -V | tail -n 1)")
INITRD=$(basename "$(ls "${ROOTFS}"/boot/initrd.img-* | sort -V | tail -n 1)")
cp "${ROOTFS}/boot/${KERNEL}" "${LIVE_DIR}/vmlinuz"
cp "${ROOTFS}/boot/${INITRD}" "${LIVE_DIR}/initrd.img"

mkdir -p "${ISO_ROOT}/boot/grub"
# Disposable installer-test ISOs boot straight to the installer entry. This is
# opt-in, used only by the unpublished runner test image; release/live defaults
# remain the regular NOVA desktop and the installer still requires confirmations.
GRUB_DEFAULT=nova-live
GRUB_TIMEOUT=5
INSTALL_TEST_KERNEL_ARG=
if [[ "${NOVA_INSTALLER_TEST_DEFAULT:-0}" == 1 ]]; then
	# GRUB's first entry is the explicit, verified test target. A named default
	# proved unreliable in the runner's hybrid BIOS/UEFI boot paths.
	GRUB_DEFAULT=0
	GRUB_TIMEOUT=30
	INSTALL_TEST_KERNEL_ARG=nova.install.test=1
fi
cat > "${ISO_ROOT}/boot/grub/grub.cfg" <<EOF
set default=${GRUB_DEFAULT}
set timeout=${GRUB_TIMEOUT}
EOF
if [[ "${NOVA_INSTALLER_TEST_DEFAULT:-0}" == 1 ]]; then
	cat >> "${ISO_ROOT}/boot/grub/grub.cfg" <<EOF
menuentry "NOVA OS — Install to disk (ERASES THE TARGET DISK)" --id=nova-installer {
	linux /live/vmlinuz boot=live username=nova hostname=nova-os quiet splash nova.install=1 ${INSTALL_TEST_KERNEL_ARG}
	initrd /live/initrd.img
}
EOF
fi
cat >> "${ISO_ROOT}/boot/grub/grub.cfg" <<EOF
menuentry "NOVA OS Live" --id=nova-live {
	linux /live/vmlinuz boot=live username=nova hostname=nova-os quiet splash
	initrd /live/initrd.img
}

menuentry "NOVA OS Live (safe graphics)" --id=nova-safe {
	linux /live/vmlinuz boot=live username=nova hostname=nova-os quiet nomodeset xforcevesa
	initrd /live/initrd.img
}

menuentry "NOVA OS Live (persistent session)" --id=nova-persistence {
	linux /live/vmlinuz boot=live username=nova hostname=nova-os quiet splash persistence
	initrd /live/initrd.img
}
EOF
if [[ "${NOVA_INSTALLER_TEST_DEFAULT:-0}" != 1 ]]; then
	cat >> "${ISO_ROOT}/boot/grub/grub.cfg" <<EOF
menuentry "NOVA OS — Install to disk (ERASES THE TARGET DISK)" --id=nova-installer {
	linux /live/vmlinuz boot=live username=nova hostname=nova-os quiet splash nova.install=1
	initrd /live/initrd.img
}
EOF
fi
if [[ "${NOVA_INSTALLER_TEST_DEFAULT:-0}" == 1 ]]; then
	grep -Fxq 'set default=0' "${ISO_ROOT}/boot/grub/grub.cfg" || die "installer test GRUB default was not configured"
	grep -Fxq 'set timeout=30' "${ISO_ROOT}/boot/grub/grub.cfg" || die "installer test GRUB menu timeout was not extended"
	[[ "$(grep -c '^menuentry ' "${ISO_ROOT}/boot/grub/grub.cfg")" == 4 ]] || die "installer test GRUB menu is incomplete"
fi

echo "STAGE: grub-mkrescue"
log "Creating hybrid BIOS/UEFI ISO"
grub-mkrescue -o "${OUTPUT}" "${ISO_ROOT}" >/dev/null

( cd "$(dirname "${OUTPUT}")" && sha256sum "$(basename "${OUTPUT}")" > "$(basename "${OUTPUT}").sha256" )

log "Done"
echo "ISO:     ${OUTPUT}"
echo "SHA256:  ${OUTPUT}.sha256"
