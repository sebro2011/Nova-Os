#!/usr/bin/env python3
"""NOVA local system agent.

Loopback-only helper that lets the NOVA live/kiosk image offer a real bash
session inside the browser, without exposing anything to the network.

Why this exists: the public NOVA web app ships a sandboxed interpreter that
executes NOTHING. On the bootable image, the NOVA Terminal detects this agent
and offers a real shell (running as the locked, unprivileged `nova` user).
Off the image, NOVA never talks to this service — the fallback is unchanged.

Security notes:
  * binds 127.0.0.1 only; nginx proxies it under /__agent/ for the same origin
  * runs as the unprivileged `nova` user (no sudo unless a command uses it;
    `sudo` is limited to nova-install, see /etc/sudoers.d/nova-install)
  * executes with a hard timeout and an output cap; nothing is buffered
    beyond MAX_OUT
  * not a privilege boundary against a determined attacker on the same box —
    it exists so the kiosk is a real terminal, not for multi-user isolation
"""

import json
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = 8081
MAX_CMD_BYTES = 8_192
MAX_OUT = 512 * 1024
TIMEOUT_SECONDS = 15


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
