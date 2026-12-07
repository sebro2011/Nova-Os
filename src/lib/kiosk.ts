/**
 * Kiosk mode turns NOVA into a zero-touch, self-contained desktop suitable
 * for the bootable live image and kiosk appliances: the first-run welcome is
 * skipped, and NOVA boots straight into the desktop.
 *
 * Detection (either is enough):
 *  - the `kiosk` query parameter (`?kiosk=1`), used by the live image autostart
 *  - the `VITE_NOVA_KIOSK=true` build-time environment variable
 */
export function isKioskMode(): boolean {
  try {
    if (import.meta.env.VITE_NOVA_KIOSK === 'true') return true;
  } catch {
    // import.meta.env is always defined under Vite; ignore in odd embedders.
  }
  try {
    const value = new URLSearchParams(window.location.search).get('kiosk');
    return value === '1' || value === 'true';
  } catch {
    return false;
  }
}
