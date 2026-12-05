"""提供 Reachy Mini 分阶段自检共用的 HTTP、播报和设备控制辅助功能。

Provide shared HTTP, reporting, and device-control helpers for the Reachy Mini stages.
"""

from __future__ import annotations

import json
import os
from datetime import datetime
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


def _parse_daemon_target() -> tuple[str, int, str, bool]:
    """解析并规范化 daemon URL，供 SDK、REST 与报告共用同一目标。

    Parse and normalize the daemon URL so the SDK, REST calls, and report share one
    target.
    """
    raw_url = os.environ.get("REACHY_DAEMON_URL", "http://127.0.0.1:8000")
    parsed = urlsplit(raw_url)
    if (
        parsed.scheme != "http"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or parsed.path not in ("", "/")
    ):
        raise ValueError(
            "REACHY_DAEMON_URL must be an http URL with a host and optional port"
        )
    host = parsed.hostname
    if ":" in host:
        raise ValueError("IPv6 REACHY_DAEMON_URL values are not supported")
    try:
        port = parsed.port if parsed.port is not None else 80
    except ValueError as exc:
        raise ValueError("REACHY_DAEMON_URL contains an invalid port") from exc
    if not 1 <= port <= 65535:
        raise ValueError("REACHY_DAEMON_URL port must be between 1 and 65535")
    local_hosts = {"localhost", "127.0.0.1"}
    is_local = host.casefold() in local_hosts
    if host.casefold() == "localhost":
        host = "127.0.0.1"
    connection_mode = "localhost_only" if is_local else "network"
    return host, port, connection_mode, is_local


DAEMON_HOST, DAEMON_PORT, DAEMON_CONNECTION_MODE, DAEMON_IS_LOCAL = (
    _parse_daemon_target()
)
DAEMON_URL = f"http://{DAEMON_HOST}:{DAEMON_PORT}"
REQUEST_TIMEOUT_SECONDS = 5


def create_reachy_mini(media_backend: str = "default") -> object:
    """按 daemon URL 显式连接目标机器人，防止 SDK 自动发现另一台设备。

    Connect explicitly to the daemon URL so the SDK cannot auto-discover and control a
    different robot.
    """
    from reachy_mini import ReachyMini

    return ReachyMini(
        host=DAEMON_HOST,
        port=DAEMON_PORT,
        connection_mode=DAEMON_CONNECTION_MODE,
        media_backend=media_backend,
    )


def get_json(path: str) -> tuple[int, object]:
    """通过带超时的 GET 请求读取 daemon 的 JSON 接口。

    Read a daemon JSON endpoint with a bounded-time GET request.
    """
    request = Request(
        f"{DAEMON_URL}{path}",
        headers={"Accept": "application/json"},
        method="GET",
    )
    with urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
        body = response.read()
        if not body:
            return response.status, None
        return response.status, json.loads(body)


def announce(message: str) -> None:
    """立即输出带自检前缀的进度信息，便于现场和 systemd 日志查看。

    Print a prefixed progress message immediately for the operator and systemd logs.
    """
    print(f"[selftest] {message}", flush=True)


def record_test_completion(name: str, result: dict) -> str:
    """记录测试完成的本地时间，并输出到 SSH/systemd 控制台日志。

    Record the local completion time and print it to the SSH/systemd console log.
    """
    completed_at = datetime.now().astimezone().isoformat(timespec="seconds")
    result["completed_at"] = completed_at
    status = str(result.get("status", "unknown")).upper()
    announce(f"{name} test {status} at {completed_at}")
    return completed_at


def check_endpoint(name: str, path: str, required: bool) -> tuple[dict, object | None]:
    """检查单个接口，并将必需接口失败与可选接口告警区分开。

    Check one endpoint and distinguish required failures from optional warnings.
    """
    result = {
        "name": name,
        "path": path,
        "required": required,
        "status": "passed",
    }
    body = None
    try:
        http_status, body = get_json(path)
        result["http_status"] = http_status
        if not 200 <= http_status < 300:
            result["status"] = "failed" if required else "warning"
            result["detail"] = f"Unexpected HTTP status {http_status}"
    except HTTPError as exc:
        result["http_status"] = exc.code
        result["status"] = "failed" if required else "warning"
        result["detail"] = f"HTTP error {exc.code}"
    except (URLError, TimeoutError, json.JSONDecodeError, OSError) as exc:
        result["status"] = "failed" if required else "warning"
        result["detail"] = f"{type(exc).__name__}: {exc}"
    return result, body


def set_global_motor_mode_disabled() -> str:
    """请求 daemon 禁用电机，并读取状态接口确认最终模式。

    Ask the daemon to disable the motors and verify the final mode through its status API.
    """
    request = Request(
        f"{DAEMON_URL}/api/motors/set_mode/disabled",
        data=b"",
        method="POST",
    )
    with urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
        if not 200 <= response.status < 300:
            raise RuntimeError(f"Could not disable motors, HTTP {response.status}")

    _, motor_status = get_json("/api/motors/status")
    if not isinstance(motor_status, dict) or motor_status.get("mode") != "disabled":
        raise RuntimeError("Reachy did not report motor mode disabled after cleanup")
    return "disabled"


def set_speaker_volume_to_max() -> int:
    """将扬声器音量设为 100，并通过状态接口确认设定结果。

    Set the speaker volume to 100 and verify the setting through the status API.
    """
    maximum = 100
    request = Request(
        f"{DAEMON_URL}/api/volume/set",
        data=json.dumps({"volume": maximum}).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=10) as response:
        if not 200 <= response.status < 300:
            raise RuntimeError(f"Could not set speaker volume, HTTP {response.status}")

    _, current = get_json("/api/volume/current")
    if not isinstance(current, dict) or current.get("volume") != maximum:
        raise RuntimeError(f"Speaker volume did not reach {maximum}: {current!r}")
    return int(current["volume"])
