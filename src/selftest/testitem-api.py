"""第一阶段：读取 Reachy daemon 的 OpenAPI 清单并检查关键接口。

Stage one reads the Reachy daemon OpenAPI inventory and checks its key endpoints.
"""

from __future__ import annotations

from selftest_common import check_endpoint, record_test_completion


READ_ONLY_ENDPOINTS = (
    ("daemon_status", "/api/daemon/status", True),
    ("motor_status", "/api/motors/status", True),
    ("camera_specs", "/api/camera/specs", True),
    ("media_status", "/api/media/status", True),
    ("full_state", "/api/state/full", True),
    ("imu", "/api/state/imu", True),
    ("head_pose", "/api/state/present_head_pose", True),
    ("body_yaw", "/api/state/present_body_yaw", True),
    ("antenna_positions", "/api/state/present_antenna_joint_positions", True),
    ("kinematics_info", "/api/kinematics/info", True),
    ("app_status", "/api/apps/current-app-status", False),
    ("app_lock_status", "/api/daemon/robot-app-lock-status", False),
    ("doa", "/api/state/doa", False),
    ("speaker_volume", "/api/volume/current", False),
    ("microphone_volume", "/api/volume/microphone/current", False),
    ("wifi_status", "/wifi/status", False),
    ("nfc_status", "/api/nfc/status", False),
)


def inventory_api(specification: object) -> dict:
    """提取 OpenAPI 文档中的 GET 路由、摘要和标签计数。

    Extract GET routes, summaries, and tag counts from an OpenAPI document.
    """
    if not isinstance(specification, dict):
        raise ValueError("OpenAPI document is not a JSON object")

    paths = specification.get("paths")
    if not isinstance(paths, dict):
        raise ValueError("OpenAPI document has no paths object")

    get_endpoints = []
    for path, operations in paths.items():
        if not isinstance(operations, dict) or "get" not in operations:
            continue
        operation = operations["get"]
        if not isinstance(operation, dict):
            continue
        get_endpoints.append(
            {
                "path": path,
                "summary": operation.get("summary", ""),
                "tags": operation.get("tags", []),
            }
        )

    if not get_endpoints:
        raise ValueError("OpenAPI document has no GET endpoints")

    tag_counts: dict[str, int] = {}
    for endpoint in get_endpoints:
        for tag in endpoint["tags"] or ["Untagged"]:
            tag_counts[tag] = tag_counts.get(tag, 0) + 1

    return {
        "version": specification.get("info", {}).get("version"),
        "get_endpoint_count": len(get_endpoints),
        "get_endpoints": get_endpoints,
        "get_endpoints_by_tag": dict(sorted(tag_counts.items())),
    }


def run_api_test() -> tuple[list[dict], dict | None]:
    """检查 OpenAPI 清单及配置的必需和可选 daemon 接口。

    Check the OpenAPI inventory and all configured required and optional daemon routes.
    """
    checks = []
    inventory = None
    inventory_result, specification = check_endpoint(
        "openapi_inventory", "/openapi.json", required=True
    )
    if inventory_result["status"] == "passed":
        try:
            inventory = inventory_api(specification)
        except (AttributeError, ValueError) as exc:
            inventory_result["status"] = "failed"
            inventory_result["detail"] = str(exc)
    record_test_completion("openapi inventory", inventory_result)
    checks.append(inventory_result)

    for name, path, required in READ_ONLY_ENDPOINTS:
        result, body = check_endpoint(name, path, required)
        if name == "daemon_status" and isinstance(body, dict):
            backend = body.get("backend_status") or {}
            result["daemon_state"] = body.get("state")
            result["daemon_version"] = body.get("version")
            result["backend_ready"] = backend.get("ready")
            result["motor_control_mode"] = backend.get("motor_control_mode")
            if body.get("state") != "running" or backend.get("ready") is not True:
                result["status"] = "failed"
                result["detail"] = "Reachy daemon is not running and ready"
        elif name == "motor_status" and isinstance(body, dict):
            result["motor_mode"] = body.get("mode")
        record_test_completion(name.replace("_", " "), result)
        checks.append(result)

    return checks, inventory
