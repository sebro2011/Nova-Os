# Wi-Fi hardware verification matrix — NOVA OS

**Status: every row below is UNTESTED on silicon.** NOVA OS images ≥ Phase 1 ship the
Debian `non-free-firmware` blobs listed here. Until a row is exercised on real
hardware with a logged result, the release notes and Install docs must claim only
"firmware present, unverified". Wired Ethernet remains the supported default.

## Test procedure (per adapter/machine)

1. Flash the ISO to USB (or boot in a VM with a pass-through Wi-Fi device — note:
   USB passthrough hides internal-adapter quirks; prefer a real laptop).
2. Boot `NOVA OS Live (serial console)` if debugging; otherwise default entry.
3. As the `nova` user in Terminal:
   - `dmesg | grep -iE 'firmware|iwlwifi|rtw|ath|brcm'` — firmware load result
   - `nmcli device wifi list` — must show networks
   - `nmcli device show wlan0 | grep -E 'STATE|CONNECTION'`
4. Join a network via Quick Settings (SSID + WPA2 password). Verify:
   - `ping -c3 1.1.1.1` and a name resolution (`getent hosts github.com`)
   - NOVA Settings → Updates "Check for updates" succeeds (HTTPS works)
5. Cold reboot; confirm the connection profile auto-connects.
6. Record kernel version (`uname -r`), adapter PCI/USB ID (`lspci -nn | grep -iE 'network|wireless'`), firmware package, result.

## Matrix (Debian 12 bookworm non-free-firmware)

| Adapter (example) | Interface type | Firmware package in image | Expected module | Result |
|---|---|---|---|---|
| Intel Centrino Advanced-N 6205 (2012) | Mini PCIe | `firmware-iwlwifi` | `iwlwifi` | UNTESTED |
| Intel Centrino Wireless-N 7260 / 7265 (2012–2014) | M.2 | `firmware-iwlwifi` | `iwlwifi` | UNTESTED |
| Intel Dual Band Wireless-AC 8260 / AC 7265 | M.2/NGFF | `firmware-iwlwifi` | `iwlwifi` | UNTESTED |
| Intel Wi-Fi 6E AX210 | M.2 CNVio | `firmware-iwlwifi` | `iwlwifi` | UNTESTED |
| Realtek RTL8723BE (2014-era) | M.2 | `firmware-realtek` | `rtw88_8723be` | UNTESTED |
| Realtek RTL8821CE | M.2 | `firmware-realtek` | `rtw_8821ce` | UNTESTED |
| Realtek RTL8822BE / RTL8852AE | M.2 | `firmware-realtek` | `rtw88_8822be` / `rtw89_8852ae` | UNTESTED |
| Atheros AR9285 (2011-era) | Mini PCIe | `firmware-atheros` | `ath9k` | UNTESTED |
| Atheros AR9485 | M.2 | `firmware-atheros` | `ath9k` | UNTESTED |
| Broadcom BCM4313 / BCM43228 | Mini PCIe | **not shipped** (`firmware-b43-installer` required, downloads at runtime) | `brcmsmac`/`wl` | NOT SUPPORTED without manual install |
| Audio DSP (Intel SOF, Skylake+) | audio | `firmware-sof-signed` | `sof_pci_henderson…` | UNTESTED (audio, not Wi-Fi) |

## Failure triage

- `dmesg` shows `firmware: failed to load iwlwifi-xxx.ucode` → package present but blob missing for exact HW ID; report the PCI ID and `apt-get install --reinstall firmware-iwlwifi` on an installed system.
- `rfkill` soft/hard blocked → Quick Settings cannot unblock hardware kill switches; document Fn-key usage.
- Connected but no throughput → out of scope for appliance support; fall back to wired Ethernet.
