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
  * runs as unprivileged `nova`, with NoNewPrivileges: sudo cannot elevate
  * exact Host/Origin + custom header + in-memory expiring execution tokens
  * trusted same-origin scripts can obtain tokens: this is not XSS isolation
  * executes with a hard timeout and an output cap; nothing is buffered
    beyond MAX_OUT
  * not a privilege boundary against a determined attacker on the same box —
    it exists so the kiosk is a real terminal, not for multi-user isolation
"""

import json
import os
import subprocess
import secrets
import selectors
import signal
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = 8081
MAX_CMD_BYTES = 8_192
MAX_OUT = 512 * 1024
TIMEOUT_SECONDS = 15
ORIGIN = "http://127.0.0.1:8080"
SESSION_TTL = 3600
MAX_BODY = MAX_CMD_BYTES * 6 + 128


class Sessions:
    def __init__(self):
        self.lock = threading.Lock()
        self.tokens = {}

    def issue(self):
        with self.lock:
            now = time.monotonic()
            self.tokens = {key: value for key, value in self.tokens.items() if value > now}
            if len(self.tokens) >= 16:
                self.tokens.pop(next(iter(self.tokens)))
            token = secrets.token_urlsafe(32)
            self.tokens[token] = now + SESSION_TTL
            return token

    def valid(self, token):
        with self.lock:
            if not token or self.tokens.get(token, 0) <= time.monotonic():
                self.tokens.pop(token, None)
                return False
            self.tokens[token] = time.monotonic() + SESSION_TTL
            return True


def run_command(command, cwd="/home/nova", timeout=TIMEOUT_SECONDS):
    """Bound output while reading, and reap the whole command process group.

    This is a short command runner, deliberately not a persistent PTY or daemon
    launcher. Background children cannot outlive the request.
    """
    output = {"stdout": bytearray(), "stderr": bytearray()}
    truncated = False
    timed_out = False
    proc = subprocess.Popen(["/bin/bash", "-lc", command], stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            cwd=cwd, start_new_session=True)
    def kill_group():
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(proc.stdout, selectors.EVENT_READ, "stdout")
            selector.register(proc.stderr, selectors.EVENT_READ, "stderr")
            deadline = time.monotonic() + timeout
            while selector.get_map():
                if time.monotonic() >= deadline:
                    timed_out = True
                    kill_group()
                    break
                if proc.poll() is not None:
                    kill_group()
                for key, _ in selector.select(min(.1, max(0, deadline - time.monotonic()))):
                    chunk = os.read(key.fileobj.fileno(), 65536)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    target = output[key.data]
                    remaining = MAX_OUT - len(target)
                    target.extend(chunk[:remaining])
                    truncated = truncated or len(chunk) > remaining
            remaining = deadline - time.monotonic()
            try:
                proc.wait(timeout=max(.001, remaining))
            except subprocess.TimeoutExpired:
                timed_out = True
                kill_group()
                proc.wait()
    finally:
        kill_group()
        proc.wait()
        proc.stdout.close()
        proc.stderr.close()
    result = {name: data.decode("utf-8", errors="replace") for name, data in output.items()}
    if timed_out:
        result["stderr"] += f"\ncommand timed out after {timeout:g}s"
    if truncated:
        result["stderr"] += "\n[output truncated]"
    result["code"] = 124 if timed_out else proc.returncode
    return result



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
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def allowed(self, write=False):
        return (self.headers.get("Host") in ("127.0.0.1:8080", "127.0.0.1:8081")
                and self.headers.get("X-Nova-Agent") == "1"
                and self.headers.get("Origin", "" if write else ORIGIN) == ORIGIN
                and self.headers.get("Sec-Fetch-Site", "same-origin") in ("same-origin", "none"))

    def do_GET(self):
        if not self.allowed():
            self._send(403, {"error": "Local same-origin agent access required."})
            return
        if self.path == "/stats":
            try:
                self._send(200, _stats())
            except Exception:
                self._send(500, {"error": "Could not read machine statistics."})
        elif self.path == "/health":
            self._send(200, {"ok": True, "service": "nova-agent", "apiVersion": 2, "shell": "/bin/bash"})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if not self.allowed(True):
            self._send(403, {"error": "Local same-origin agent access required."})
            return
        if self.path not in ("/session", "/exec"):
            self._send(404, {"error": "not found"})
            return
        try:
            self.connection.settimeout(5)
            length = int(self.headers.get("Content-Length", "0"))
            if (not 0 < length <= MAX_BODY or self.headers.get("Transfer-Encoding")
                    or self.headers.get("Content-Type") != "application/json"):
                raise ValueError("A bounded JSON body is required.")
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            if self.path == "/session":
                if payload != {}:
                    raise ValueError("Session request must be empty.")
                self._send(200, {"token": self.server.sessions.issue()})
                return
            auth = self.headers.get("Authorization", "")
            if not auth.startswith("Bearer ") or not self.server.sessions.valid(auth[7:]):
                self._send(401, {"error": "Agent session expired. Retry the command to reconnect."})
                return
            if not isinstance(payload, dict) or set(payload) != {"command"}:
                raise ValueError("Exactly one command field is required.")
            command = payload["command"]
            if (not isinstance(command, str) or not command.strip() or "\x00" in command
                    or len(command.encode("utf-8")) > MAX_CMD_BYTES):
                raise ValueError("Command must be nonempty text of at most 8192 UTF-8 bytes.")
        except (ValueError, UnicodeError, OSError):
            self._send(400, {"error": "Invalid command request or body limit exceeded."})
            return
        if not self.server.command_lock.acquire(blocking=False):
            self._send(409, {"error": "Another terminal command is running."})
            return
        try:
            result = run_command(command)
        except Exception:
            self._send(500, {"error": "Could not execute the command."})
        else:
            self._send(200, result)
        finally:
            self.server.command_lock.release()


def make_server(address=(HOST, PORT)):
    server = ThreadingHTTPServer(address, Handler)
    server.sessions = Sessions()
    server.command_lock = threading.Lock()
    return server


if __name__ == "__main__":
    make_server().serve_forever()
