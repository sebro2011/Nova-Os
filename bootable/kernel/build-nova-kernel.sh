#!/bin/bash
# Build a NOVA-branded kernel from the Debian linux-source package.
#
# The stock Debian image kernel is replaced by one built here with
# CONFIG_LOCALVERSION="-nova-os" (so `uname -r` shows e.g. 6.1.0-21-nova-os).
# Every driver remains configured exactly as Debian ships it — only the
# version string and nothing else changes. Secure Boot must stay disabled
# (the kernel is not signed), exactly as documented in bootable/README.md.
set -euo pipefail
log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

SRC_PKG="$(dpkg-query -W -f='${Package}' linux-source-6.1 2>/dev/null || true)"
[[ "${SRC_PKG}" == linux-source-6.1 ]] || die "linux-source-6.1 not installed"

KERNEL_TARBALL="$(ls /usr/src/linux-source-6.1.tar.* 2>/dev/null | head -n 1 || true)"
[[ -n "${KERNEL_TARBALL}" ]] || die "kernel source tarball not found under /usr/src"

WORK=/usr/src/nova-kernel
rm -rf "${WORK}"
mkdir -p "${WORK}"
log "Extracting ${KERNEL_TARBALL}"
tar -xf "${KERNEL_TARBALL}" -C "${WORK}" --strip-components=1
# Removing the tarball right after extraction saves ~150 MB regardless of
# how the rest of the build goes.
rm -f "${KERNEL_TARBALL}" 

BASE_CONFIG="$(ls -1 /boot/config-*-amd64 | sort -V | tail -n 1)"
[[ -f "${BASE_CONFIG}" ]] || die "stock kernel config not found in /boot"
log "Using Debian config: ${BASE_CONFIG}"
cp "${BASE_CONFIG}" "${WORK}/.config"

cd "${WORK}"
./scripts/config --set-str LOCALVERSION "-nova-os"
./scripts/config --disable LOCALVERSION_AUTO
make olddefconfig

JDIR="$(nproc)"
log "Building bzImage + modules with ${JDIR} jobs (this is the long pole)"
make -j"${JDIR}" bindeb-pkg

NEWDEB="$(ls /usr/src/linux-image-*-nova-os*.deb 2>/dev/null | sort -V | tail -n 1)"
[[ -n "${NEWDEB}" ]] || die "kernel .deb was not produced"
log "Installing ${NEWDEB}"
dpkg -i "${NEWDEB}"

# Mark the NOVA kernel manual so autoremove cannot sweep it away.
NOVA_PKG="$(dpkg-query -W -f='${Package}' linux-image-*-nova-os* 2>/dev/null | head -n 1 || true)"
[[ -n "${NOVA_PKG}" ]] || die "NOVA kernel package not registered after install"
apt-mark manual "${NOVA_PKG}"

# Remove the stock kernel, the source and all build-only packages so the
# live filesystem only carries the NOVA kernel (and nothing heavier).
log "Removing the stock kernel and build dependencies"
# Never remove runtime pieces the image needs: initramfs-tools (initrd for
# every boot), kmod (module loading), rsync (installer), cpio (initramfs).
apt-mark manual initramfs-tools kmod rsync cpio
apt-get purge -y "linux-image-6.1*-amd64" linux-image-amd64 linux-source-6.1 \
	build-essential bc bison flex dwarves pkg-config file \
	libdw-dev libelf-dev libncurses-dev libssl-dev || true
apt-get autoremove --purge -y
apt-get clean

# The kernel build tree and produced packages are not part of the OS — remove
# them (this is what blew the 4 GiB squashfs cap on the v1.0.10 attempt).
log "Removing the kernel build tree and produced packages"
rm -rf "${WORK}" /usr/src/linux-source-6.1.tar.* \
	/usr/src/linux-image-*-nova-os*.deb \
	/usr/src/linux-headers-*-nova-os*.deb \
	/usr/src/linux-libc-dev*.deb

ls -1 /boot/vmlinuz-*nova-os* >/dev/null 2>&1 || die "nova kernel missing from /boot after install"
log "NOVA kernel installed: $(ls -1 /boot/ | grep nova-os | tr '\n' ' ')"
