#!/usr/bin/env python3
"""NOVA local system agent.

Loopback-only helper that lets the NOVA live/kiosk image offer a real bash
session inside the browser, without exposing anything to the network.

Why this exists: the public NOVA web app ships a sandboxed interpreter that
executes NOTHING. On the bootable image, the NOVA Terminal detects this agent
and offers a real shell (running as the locked, unprivileged `nova` user).
Off the image, NOVA never talks to this service — the fallback is unchanged.

Endpoints:
  GET  /health   -> {ok, service, shell}
  POST /exec     -> {command} -> {stdout, stderr, code}
  GET  /stats    -> live CPU/memory/uptime/disk telemetry (read from /proc)

Security notes:
  * binds 127.0.0.1 only; nginx proxies it under /__agent/ for the same origin
  * runs as the unprivileged `nova` user (no sudo unless a command uses it;
    `sudo` is limited to nova-install and nova-system, see /etc/sudoers.d/)
  * executes with a hard timeout and an output cap; nothing is buffered
    beyond MAX_OUT
  * not a privilege boundary against a determined attacker on the same box —
    it exists so the kiosk is a real terminal, not for multi-user isolation
"""

import json
import os
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = 8081
MAX_CMD_BYTES = 8_192
MAX_OUT = 512 * 1024
TIMEOUT_SECONDS = 15


def _cpu_times():
    try:
        with open("/proc/stat", "r", encoding="utf-8") as handle:
            fields = handle.readline().split()
        if fields and fields[0] == "cpu":
            return [int(x) for x in fields[1:]]
    except OSError:
        pass
    return None


def _meminfo():
    info = {}
    try:
        with open("/proc/meminfo", "r", encoding="utf-8") as handle:
            for line in handle:
                key, _, rest = line.partition(":")
                info[key.strip()] = int(rest.strip().split()[0])
    except (OSError, ValueError, IndexError):
        pass
    return info


def _uptime_seconds():
    try:
        with open("/proc/uptime", "r", encoding="utf-8") as handle:
            return float(handle.read().split()[0])
    except (OSError, ValueError, IndexError):
        return None


def _disk():
    try:
        st = os.statvfs("/")
        total = st.f_blocks * st.f_frsize
        free = st.f_bfree * st.f_frsize
        avail = st.f_bavail * st.f_frsize
        return total, total - free, avail
    except OSError:
        return None, None, None


def _stats():
    import time as _time

    times0 = _cpu_times()
    _time.sleep(0.25)
    times1 = _cpu_times()
    cpu = None
    if times0 and times1 and len(times0) == len(times1):
        totals = [b - a for a, b in zip(times0, times1)]
        total = sum(totals)
        idle = totals[3] + (totals[4] if len(totals) > 4 else 0)
        if total > 0:
            cpu = max(0, min(100, round(100.0 * (1.0 - idle / total))))

    mem = _meminfo()
    mem_total = mem.get("MemTotal")
    mem_available = mem.get("MemAvailable")

    def kib_to_mb(value):
        return round(value / 1024, 1) if value is not None else None

    disk_total, disk_used, disk_avail = _disk()

    def bytes_to_gb(value):
        return round(value / (1024 ** 3), 1) if value else None

    try:
        load1 = os.getloadavg()[0]
    except OSError:
        load1 = None

    return {
        "cpuPercent": cpu,
        "memTotalMb": kib_to_mb(mem_total),
        "memAvailableMb": kib_to_mb(mem_available),
        "memUsedMb": kib_to_mb(mem_total - mem_available) if mem_total is not None and mem_available is not None else None,
        "loadAvg1": round(load1, 2) if load1 is not None else None,
        "uptimeSeconds": int(_uptime_seconds() or 0),
        "diskTotalGb": bytes_to_gb(disk_total),
        "diskUsedGb": bytes_to_gb(disk_used),
        "diskAvailableGb": bytes_to_gb(disk_avail),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "nova-agent/1.0"

    def log_message(self, format, *args):  # keep kiosk logs quiet
        return

    def _send(self, code: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/stats":
            try:
                self._send(200, _stats())
            except Exception as exc:  # never leak a traceback
                self._send(500, {"error": f"stats error: {exc}"})
            return

        if self.path in ("/", "/health"):
            self._send(200, {"ok": True, "service": "nova-agent", "shell": "/bin/bash"})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/exec":
            self._send(404, {"error": "not found"})
            return
        try:
            length = min(int(self.headers.get("Content-Length", "0") or "0"), MAX_CMD_BYTES + 1024)
            if length <= 0:
                self._send(400, {"error": "missing body"})
                return
            raw = self.rfile.read(length)
            payload = json.loads(raw.decode("utf-8", errors="replace"))
            command = payload.get("command")
            if not isinstance(command, str) or not command.strip():
                self._send(400, {"error": "command required"})
                return
            command = command[:MAX_CMD_BYTES]
            proc = subprocess.run(
                ["/bin/bash", "-lc", command],
                capture_output=True,
                text=True,
                errors="replace",
                timeout=TIMEOUT_SECONDS,
                cwd="/home/nova",
            )
            self._send(200, {
                "stdout": proc.stdout[-MAX_OUT:],
                "stderr": proc.stderr[-MAX_OUT:],
                "code": proc.returncode,
            })
        except subprocess.TimeoutExpired:
            self._send(200, {"stdout": "", "stderr": f"command timed out after {TIMEOUT_SECONDS}s", "code": 124})
        except (json.JSONDecodeError, ValueError):
            self._send(400, {"error": "invalid JSON body"})
        except Exception as exc:  # never leak a traceback into the browser
            self._send(500, {"error": f"agent error: {exc}"})


if __name__ == "__main__":
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
