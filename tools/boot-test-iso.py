#!/usr/bin/env python3
"""Boot an untouched live ISO without disks; retain VGA/serial/QEMU evidence.

Desktop readiness is an OCR smoke check, NOT service, installer or hardware validation.
Requires qemu-system-x86_64, tesseract and Pillow. All control sockets are local UNIX.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time


def plasma_panel_pixels_visible(image_path):
    """Detect the colored KDE panel when small on-screen labels defeat OCR."""
    from PIL import Image

    with Image.open(image_path) as source:
        image = source.convert('RGB')
        width, height = image.size
        if width < 320 or height < 240:
            return False
        band = image.crop((0, int(height * 0.94), width, height))
        pixels = list(band.getdata())
    colorful = sum(1 for red, green, blue in pixels
                   if max(red, green, blue) >= 60 and max(red, green, blue) - min(red, green, blue) >= 28)
    return colorful >= max(24, int(len(pixels) * 0.003))


def desktop_visible(text, image_path=None):
    """Recognize KDE's desktop using OCR, with a bottom-panel visual fallback."""
    import re
    normalized = text.lower()
    words = set(re.findall(r'[a-z]+', normalized))
    plasma_panel = bool(words & {'launcher', 'applications', 'plasma'})
    desktop_surface = bool(words & {'home', 'dolphin', 'trash', 'systemsettings'})
    if plasma_panel and desktop_surface:
        return True
    month = r'(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)'
    clock_and_date = (re.search(r'\b\d{1,2}:\d{2}\b', normalized)
                      and re.search(rf'\b\d{{1,2}}\s+{month}\s+20\d{{2}}\b', normalized))
    if (image_path is None or words & {'firefox', 'mozilla', 'duckduckgo', 'login', 'password'}
            or not (plasma_panel or clock_and_date)):
        return False
    return plasma_panel_pixels_visible(image_path)


class QMP:
    def __init__(self, path):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(10)
        self.sock.connect(str(path))
        self.stream = self.sock.makefile('rwb')
        json.loads(self.stream.readline())
        self.execute('qmp_capabilities')

    def execute(self, name, arguments=None):
        self.stream.write((json.dumps({'execute': name, 'arguments': arguments or {}}) + '\n').encode())
        self.stream.flush()
        while True:
            result = json.loads(self.stream.readline())
            if 'error' in result:
                raise RuntimeError(result['error'])
            if 'return' in result:
                return result['return']

    def close(self):
        self.stream.close()
        self.sock.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--iso', type=Path, required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--firmware', choices=['bios', 'uefi'], default='bios')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--timeout', type=int, default=600)
    args = parser.parse_args()
    iso, out = args.iso.resolve(), args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    with iso.open('rb') as source:
        actual = hashlib.file_digest(source, 'sha256').hexdigest()
    if actual != args.sha256.lower():
        raise SystemExit('ISO digest mismatch; refusing to boot')
    result = {'firmware': args.firmware, 'iso_sha256': actual, 'desktop_detected': False,
              'method': 'untouched ISO, optical boot, OCR of guest VGA, no disks/network',
              'limitations': 'No service/API/installer/persistence/hardware or Secure Boot assertions.'}
    qmp = None
    process = None
    from PIL import Image
    try:
        with tempfile.TemporaryDirectory(prefix='nova-qemu-') as temp:
            work = Path(temp)
            command = ['qemu-system-x86_64', '-machine', 'q35', '-m', '4096', '-smp', '2',
                       '-accel', 'kvm' if os.access('/dev/kvm', os.R_OK | os.W_OK) else 'tcg',
                       '-boot', 'order=d,menu=off', '-cdrom', str(iso), '-nic', 'none',
                       '-vga', 'std', '-display', 'none', '-monitor', 'none',
                       '-serial', f'file:{out / "serial.log"}',
                       '-qmp', f'unix:{work / "qmp.sock"},server=on,wait=off', '-no-reboot']
            if args.firmware == 'uefi':
                code = Path('/usr/share/OVMF/OVMF_CODE_4M.fd')
                variables = Path('/usr/share/OVMF/OVMF_VARS_4M.fd')
                shutil.copyfile(variables, work / 'vars.fd')
                command += ['-drive', f'if=pflash,format=raw,readonly=on,file={code}',
                            '-drive', f'if=pflash,format=raw,file={work / "vars.fd"}']
            result['acceleration'] = command[command.index('-accel') + 1]
            (out / 'command.json').write_text(json.dumps(command, indent=2))
            started = time.monotonic()
            with (out / 'qemu.log').open('wb') as log:
                process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
                while not (work / 'qmp.sock').exists():
                    if process.poll() is not None or time.monotonic() - started > 30:
                        raise RuntimeError('QEMU did not start; inspect qemu.log')
                    time.sleep(0.2)
                qmp = QMP(work / 'qmp.sock')
                next_capture = 0
                consecutive = 0
                while time.monotonic() - started < args.timeout:
                    if process.poll() is not None:
                        raise RuntimeError(f'Guest/QEMU exited early: {process.returncode}')
                    elapsed = int(time.monotonic() - started)
                    if elapsed >= next_capture:
                        ppm = work / 'screen.ppm'
                        qmp.execute('screendump', {'filename': str(ppm)})
                        png = out / f'screen-{elapsed:04d}s.png'
                        with Image.open(ppm) as image:
                            image.save(png)
                        text = subprocess.run(['tesseract', str(png), 'stdout', '--psm', '11'],
                                              check=True, capture_output=True, text=True, timeout=30).stdout
                        png.with_suffix('.txt').write_text(text)
                        print(f'{args.firmware}: {elapsed}s: {text[:300]!r}', flush=True)
                        consecutive = consecutive + 1 if desktop_visible(text, png) else 0
                        # Two separate captures avoid accepting a transient splash/partial frame.
                        if consecutive >= 2:
                            shutil.copyfile(png, out / 'desktop.png')
                            result['desktop_detected'] = True
                            result['elapsed_seconds'] = elapsed
                            break
                        next_capture = elapsed + 30
                    time.sleep(1)
                if not result['desktop_detected']:
                    raise RuntimeError('Desktop OCR not confirmed before deadline; inspect screenshots (OCR can false-negative)')
    except Exception as error:
        result['error'] = str(error)
        raise
    finally:
        if qmp:
            qmp.close()
        if process and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        report = json.dumps(result, indent=2) + '\n'
        (out / 'result.json').write_text(report)
        if os.environ.get('GITHUB_ACTIONS') == 'true':
            frames = sorted(out.glob('screen-*.txt'))
            for frame in frames[-2:]:
                report += '\n' + frame.name + '\n' + frame.read_text()[:6000]
            escaped = report.replace('%', '%25').replace('\r', '%0D').replace('\n', '%0A')
            print('::notice title=NOVA boot evidence::' + escaped, flush=True)


if __name__ == '__main__':
    main()
