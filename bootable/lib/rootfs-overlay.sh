#!/usr/bin/env bash
# Serialize repository overlay with image-root ownership, never runner UID/GID.
# Do not recursively chown a rootfs with host /dev bind mounts attached.
nova_rootfs_overlay_archive() {
    tar --owner=0 --group=0 --numeric-owner -C "$1" -cf - .
}
