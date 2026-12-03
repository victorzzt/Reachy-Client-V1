"""第五阶段：识别当前无线网络，并用英语播报连接和 IP 地址信息。

Stage five identifies the active Wi-Fi connection and announces its connection and IP
address details in English.
"""

from __future__ import annotations

import ipaddress
import json
import re
import subprocess
from pathlib import Path

from selftest_common import DAEMON_IS_LOCAL, announce, get_json
from tts import speak_many


WIFI_INTERFACE_PREFIXES = ("wl",)


def _decode_iw_ssid(value: str) -> str:
    """解码 iw 将 SSID 字节写成的 ``\\xNN``，并保留真实空格和 Unicode。

    Decode iw's ``\\xNN`` escaped SSID bytes while preserving literal spaces and
    Unicode text.
    """
    decoded = bytearray()
    index = 0
    while index < len(value):
        if value[index] == "\\" and index + 1 < len(value):
            if value[index + 1] == "\\":
                decoded.append(ord("\\"))
                index += 2
                continue
            match = re.match(r"x([0-9a-fA-F]{2})", value[index + 1 :])
            if match:
                decoded.append(int(match.group(1), 16))
                index += 4
                continue
        decoded.extend(value[index].encode("utf-8"))
        index += 1
    try:
        return decoded.decode("utf-8")
    except UnicodeDecodeError:
        return decoded.decode("utf-8", errors="replace")


def _find_value(payload: object, names: tuple[str, ...]) -> object | None:
    """在状态对象中递归查找指定字段，同时避免遍历无关网络列表。

    Recursively find a named field in a status object without traversing unrelated
    network lists.
    """
    if isinstance(payload, dict):
        for name in names:
            if name in payload:
                return payload[name]
        for value in payload.values():
            found = _find_value(value, names)
            if found is not None:
                return found
    return None


def _wifi_connection() -> tuple[bool, str | None, str]:
    """从 daemon 状态判断 Wi-Fi 是否连接，并返回 SSID 与连接模式。

    Read the daemon status to determine Wi-Fi association and return the SSID and mode.
    """
    status_code, payload = get_json("/wifi/status")
    if not 200 <= status_code < 300 or not isinstance(payload, dict):
        raise RuntimeError(f"Wi-Fi status endpoint returned HTTP {status_code}")

    mode_value = _find_value(payload, ("mode", "wifi_mode", "connection_mode"))
    mode = str(mode_value or "").strip().casefold().replace("-", "_")
    connected_value = _find_value(payload, ("connected", "is_connected", "wifi_connected"))
    ssid_value = _find_value(
        payload,
        ("connected_network", "connected_ssid", "current_ssid", "ssid"),
    )
    ssid = ssid_value if isinstance(ssid_value, str) else None
    if ssid == "":
        ssid = None

    if isinstance(connected_value, bool):
        connected = connected_value
    elif mode in {"wlan", "wifi", "station", "client", "connected"}:
        connected = True
    elif mode in {"hotspot", "ap", "access_point", "disconnected", "offline"}:
        connected = False
    elif ssid:
        connected = True
    else:
        raise ValueError(f"Could not determine Wi-Fi connection state from {payload!r}")

    if connected and not ssid:
        raise ValueError(f"Wi-Fi is connected but the SSID is missing from {payload!r}")
    return connected, ssid, mode


def _wifi_interfaces(ssid: str | None = None) -> list[str]:
    """通过 iw 或 sysfs 识别无线网卡，避免把有线接口地址当作 Wi-Fi 地址。

    Identify wireless interfaces through iw or sysfs and, when an SSID is known, return
    only interfaces associated with that network so Ethernet or hotspot addresses are
    never reported as the client's Wi-Fi address.
    """
    interfaces = []
    iw_available = False
    try:
        response = subprocess.run(
            ["iw", "dev"],
            check=True,
            capture_output=True,
            text=True,
            timeout=5,
        )
        iw_available = True
        interfaces = [
            line.split()[1]
            for line in response.stdout.splitlines()
            if line.strip().startswith("Interface ") and len(line.split()) >= 2
        ]
    except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
        pass

    if not interfaces:
        network_root = Path("/sys/class/net")
        if network_root.is_dir():
            names = [entry.name for entry in network_root.iterdir()]
            interfaces = [
                name
                for name in names
                if (network_root / name / "wireless").exists()
                or (network_root / name / "phy80211").exists()
            ]
        else:
            import socket

            names = [name for _, name in socket.if_nameindex()]
            interfaces = [
                name
                for name in names
                if any(name.startswith(prefix) for prefix in WIFI_INTERFACE_PREFIXES)
            ]

    interfaces = sorted(set(interfaces))
    if ssid and iw_available:
        associated = []
        for interface in interfaces:
            try:
                response = subprocess.run(
                    ["iw", "dev", interface, "link"],
                    check=True,
                    capture_output=True,
                    text=True,
                    timeout=5,
                )
            except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
                continue
            linked_ssid = None
            for line in response.stdout.splitlines():
                if not line.strip().startswith("SSID:"):
                    continue
                raw_ssid = line.partition(":")[2]
                if raw_ssid.startswith(" "):
                    raw_ssid = raw_ssid[1:]
                linked_ssid = _decode_iw_ssid(raw_ssid)
                break
            if linked_ssid == ssid:
                associated.append(interface)
        if associated:
            return associated
        raise RuntimeError(f"No Wi-Fi interface is associated with SSID {ssid!r}")

    if ssid and len(interfaces) > 1:
        raise RuntimeError(
            "Could not associate the reported SSID with one of multiple Wi-Fi interfaces"
        )
    return interfaces


def _interface_addresses(interface: str, family: int) -> list[str]:
    """只读取指定无线接口的全局地址，并排除临时无效或链路本地地址。

    Read global-scope addresses from one wireless interface, excluding tentative,
    deprecated, loopback, and link-local addresses.
    """
    command = ["ip", "-j", f"-{family}", "addr", "show", "dev", interface]
    try:
        response = subprocess.run(
            command,
            check=True,
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(
            f"Could not read IPv{family} addresses for Wi-Fi interface {interface}: {exc}"
        ) from exc

    try:
        records = json.loads(response.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"ip returned invalid JSON for {interface}") from exc

    addresses = []
    for record in records:
        for item in record.get("addr_info", []):
            if item.get("scope") != "global":
                continue
            flags = set(item.get("flags", []))
            flags.update(
                name for name in ("tentative", "deprecated", "dadfailed")
                if item.get(name) is True
            )
            if flags.intersection({"tentative", "deprecated", "dadfailed"}):
                continue
            raw_address = item.get("local")
            try:
                address = ipaddress.ip_address(raw_address)
            except (TypeError, ValueError):
                continue
            if address.is_loopback or address.is_link_local or address.is_unspecified:
                continue
            addresses.append(str(address))
    return addresses


def _wifi_addresses(interfaces: list[str]) -> tuple[list[str], list[str]]:
    """合并指定无线接口的 IPv4 与 IPv6 地址，并去重排序。

    Collect, deduplicate, and sort IPv4 and IPv6 addresses from the supplied wireless
    interfaces.
    """
    ipv4_addresses = []
    ipv6_addresses = []
    for interface in interfaces:
        ipv4_addresses.extend(_interface_addresses(interface, 4))
        ipv6_addresses.extend(_interface_addresses(interface, 6))
    return sorted(set(ipv4_addresses)), sorted(set(ipv6_addresses))


def run_wifi_test(mini: object | None = None) -> dict:
    """收集 Wi-Fi SSID、仅无线网卡的 IPv4/IPv6 状态并逐条进行英语播报。

    Collect the Wi-Fi SSID and Wi-Fi-interface IPv4/IPv6 state, then announce each
    detail in English.
    """
    result = {
        "status": "failed",
        "connected": None,
        "ssid": None,
        "wifi_interfaces": [],
        "ipv4_address": None,
        "has_ipv6_address": None,
        "voice": None,
        "spoken_messages": [],
        "errors": [],
    }
    try:
        connected, ssid, raw_status = _wifi_connection()
        result["connected"] = connected
        result["ssid"] = ssid
        result["wifi_mode"] = raw_status

        if connected:
            messages = [f"I am connected to {ssid}."]
            if not DAEMON_IS_LOCAL:
                result["errors"].append(
                    "The daemon is remote; local wireless interfaces cannot safely "
                    "identify the robot's IP addresses"
                )
            else:
                try:
                    result["wifi_interfaces"] = _wifi_interfaces(ssid)
                    if not result["wifi_interfaces"]:
                        raise RuntimeError("No Wi-Fi network interface was found")
                    ipv4_addresses, ipv6_addresses = _wifi_addresses(
                        result["wifi_interfaces"]
                    )
                    if ipv4_addresses:
                        result["ipv4_address"] = ipv4_addresses[0]
                        messages.append(f"My IP address is {ipv4_addresses[0]}.")
                    else:
                        result["errors"].append("No Wi-Fi IPv4 address was found")
                    result["has_ipv6_address"] = bool(ipv6_addresses)
                    messages.append(
                        "I have an IPv6 address."
                        if ipv6_addresses
                        else "I do not have an IPv6 address."
                    )
                except Exception as exc:
                    result["errors"].append(
                        f"Could not inspect Wi-Fi IP addresses: {exc}"
                    )
        else:
            messages = [
                "I am not connected to WiFi, please use the reechee app to connect to WiFi."
            ]

        tts_results = speak_many(messages, mini=mini)
        for message, tts_result in zip(messages, tts_results):
            if tts_result["status"] == "passed":
                result["spoken_messages"].append(message)
                if result.get("voice") is None:
                    result["voice"] = tts_result.get("voice")
            else:
                result["errors"].append(
                    f"Could not speak Wi-Fi message: {tts_result.get('error', 'unknown TTS error')}"
                )
        if not result["errors"] and len(result["spoken_messages"]) == len(messages):
            result["status"] = "passed"
    except Exception as exc:
        result["errors"].append(f"{type(exc).__name__}: {exc}")

    if result["status"] == "passed":
        announce("Wi-Fi status announcement completed")
    else:
        announce("Wi-Fi status test did not complete cleanly; see the JSON report")
    return result
