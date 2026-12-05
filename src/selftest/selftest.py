#!/usr/bin/env python3
"""运行 Reachy Mini 的分阶段 API、相机、语音、动作和 Wi-Fi 自检。

Run Reachy Mini's staged API, camera, voice, motion, and Wi-Fi self-tests.
"""

from __future__ import annotations

import copy
import importlib.util
import json
import os
import signal
import sys
import tempfile
from contextlib import ExitStack
from datetime import datetime, timezone
from pathlib import Path
from types import ModuleType

from selftest_common import DAEMON_URL, announce, record_test_completion

SELFTEST_DIR = Path(__file__).resolve().parent
REPORT_PATH = Path(
    os.environ.get(
        "REACHY_SELFTEST_REPORT",
        "/home/pollen/apps/logs/selftest-last.json",
    )
).expanduser()
_TESTITEMS: dict[str, ModuleType] = {}
_ACTIVE_POSE_STATE: dict | None = None
_ACTIVE_RUN: dict | None = None
_POSE_CLEANUP_COMPLETE = False
_REPORT_WRITTEN = False


def _handle_termination(signum: int, frame: object) -> None:
    """把 systemd 的 SIGTERM 转成会经过主流程 finally 的正常 Python 退出。

    Convert systemd's SIGTERM into a Python exit that runs the main flow's ``finally``.
    """
    raise SystemExit(128 + signum)


def _finalize_run() -> None:
    """在主流程的 finally 中收回头部并保存中断报告。

    Retract the head and write an interruption report synchronously from the runner's
    ``finally`` block, where SDK background threads can still be started safely.
    """
    global _POSE_CLEANUP_COMPLETE, _REPORT_WRITTEN
    cleanup_result = None
    if not _POSE_CLEANUP_COMPLETE and _ACTIVE_POSE_STATE:
        if not _ACTIVE_POSE_STATE.get("motors_may_have_changed"):
            _POSE_CLEANUP_COMPLETE = True
        else:
            try:
                cleanup_result = _cleanup_startup_pose(_ACTIVE_POSE_STATE)
            except BaseException as exc:
                cleanup_result = {
                    "status": "failed",
                    "parked_in_sleep_pose": False,
                    "motor_mode_after": None,
                    "errors": [f"{type(exc).__name__}: {exc}"],
                }
            if (
                cleanup_result.get("status") == "passed"
                or cleanup_result.get("motor_mode_after") == "disabled"
            ):
                _POSE_CLEANUP_COMPLETE = True

    if cleanup_result is not None and cleanup_result.get("status") != "passed":
        print(
            f"[selftest] Emergency motor cleanup failed: {cleanup_result.get('errors', [])}",
            file=sys.stderr,
            flush=True,
        )

    if _REPORT_WRITTEN and cleanup_result is not None:
        try:
            _update_completed_report(cleanup_result)
        except Exception as exc:
            print(
                f"[selftest] Could not refresh the report after motor cleanup: {exc}",
                file=sys.stderr,
                flush=True,
            )

    if not _REPORT_WRITTEN and _ACTIVE_RUN:
        checks = _ACTIVE_RUN["checks"]
        details = _ACTIVE_RUN["details"]
        final_cleanup = _record_final_cleanup_result(
            checks, details, cleanup_result
        )
        if _ACTIVE_POSE_STATE is not None:
            details.setdefault("startup_pose", _ACTIVE_POSE_STATE)
        if _ACTIVE_POSE_STATE is not None and _ACTIVE_POSE_STATE.get("status") == "pending":
            _ACTIVE_POSE_STATE["status"] = "failed"
            _ACTIVE_POSE_STATE.setdefault("errors", []).append(
                "The self-test exited before the startup stage completed"
            )
            startup_check = next(
                (check for check in checks if check.get("name") == "startup_pose"),
                None,
            )
            if startup_check is None:
                append_check(
                    checks,
                    "startup_pose",
                    "ReachyMini.enable_motors/wake_up before API checks",
                    True,
                    _ACTIVE_POSE_STATE,
                )
            else:
                startup_check.update(_ACTIVE_POSE_STATE)
        if not any(check.get("name") == "selftest_interrupted" for check in checks):
            append_check(
                checks,
                "selftest_interrupted",
                "selftest.py shutdown handler",
                True,
                {
                    "status": "failed",
                    "errors": [
                        "Self-test stopped before its normal report was written"
                    ],
                },
            )
        report = {
            "started_at": _ACTIVE_RUN["started_at"],
            "daemon_url": DAEMON_URL,
            "daemon_version": None,
            "motor_control_mode": None,
            "motor_control_mode_after": (final_cleanup or {}).get("motor_mode_after"),
            "status": "failed",
            "summary": {
                "checks": len(checks),
                "passed": sum(check.get("status") == "passed" for check in checks),
                "warnings": sum(check.get("status") == "warning" for check in checks),
                "failed_required": sum(
                    check.get("required") and check.get("status") == "failed"
                    for check in checks
                ),
            },
            "api_inventory": _ACTIVE_RUN.get("inventory"),
            "details": details,
            "checks": checks,
        }
        try:
            write_report(report)
            _ACTIVE_RUN["report"] = report
            _REPORT_WRITTEN = True
        except Exception as exc:
            print(f"[selftest] Could not write interrupted report: {exc}", file=sys.stderr)


def _update_completed_report(cleanup_result: dict) -> None:
    """把 finally 中最后一次电机清理结果同步到已生成的报告。

    Update the completed report with the final motor-cleanup result produced by the
    outer ``finally`` block.
    """
    if not _ACTIVE_RUN:
        return
    report = _ACTIVE_RUN.get("report")
    if not isinstance(report, dict):
        return

    report = copy.deepcopy(report)
    details = copy.deepcopy(_ACTIVE_RUN["details"])
    checks = copy.deepcopy(_ACTIVE_RUN["checks"])
    final_cleanup = _record_final_cleanup_result(checks, details, cleanup_result)

    report["motor_control_mode_after"] = (final_cleanup or {}).get("motor_mode_after")
    report["details"] = details
    report["checks"] = checks
    failed_required = sum(
        check.get("required") and check.get("status") == "failed" for check in checks
    )
    report["status"] = "passed" if failed_required == 0 else "failed"
    report["summary"] = {
        "checks": len(checks),
        "passed": sum(check.get("status") == "passed" for check in checks),
        "warnings": sum(check.get("status") == "warning" for check in checks),
        "failed_required": failed_required,
    }
    write_report(report)
    _ACTIVE_RUN["report"] = report
    _ACTIVE_RUN["details"] = details
    _ACTIVE_RUN["checks"] = checks


def _record_final_cleanup_result(
    checks: list[dict],
    details: dict,
    cleanup_result: dict | None,
) -> dict | None:
    """统一记录最终清理尝试，避免报告详情与必需检查状态不一致。

    Keep the final cleanup attempt consistent across report details and its required
    check, preserving earlier attempts when a retry occurs.
    """
    previous_result = details.get("motion_cleanup")
    attempts = details.get("motion_cleanup_attempts", [])
    if cleanup_result is not None:
        if previous_result is not None and previous_result is not cleanup_result:
            if not attempts:
                attempts.append(previous_result)
            attempts.append(cleanup_result)
            details["motion_cleanup_attempts"] = attempts
        details["motion_cleanup"] = cleanup_result

    final_result = cleanup_result or details.get("motion_cleanup")
    if final_result is None:
        return None

    motion_result = details.get("motion_demo")
    if isinstance(motion_result, dict):
        motion_result["cleanup"] = final_result
        motion_result["parked_in_sleep_pose"] = final_result.get(
            "parked_in_sleep_pose", False
        )
        motion_result["motor_mode_after"] = final_result.get("motor_mode_after")

    motion_check = next(
        (check for check in checks if check.get("name") == "motion_emotion_and_sound_demo"),
        None,
    )
    if motion_check is not None:
        motion_check["cleanup"] = final_result
        motion_check["parked_in_sleep_pose"] = final_result.get(
            "parked_in_sleep_pose", False
        )
        motion_check["motor_mode_after"] = final_result.get("motor_mode_after")

    cleanup_check = next(
        (check for check in checks if check.get("name") == "motor_cleanup"),
        None,
    )
    if cleanup_check is None:
        cleanup_check = append_check(
            checks,
            "motor_cleanup",
            "ReachyMini.goto_sleep/disable_motors",
            True,
            final_result,
        )
    else:
        cleanup_check.update(final_result)
    if attempts:
        cleanup_check["attempts"] = attempts
    return final_result


def load_testitem(name: str) -> ModuleType:
    """加载并缓存名为 ``testitem-<name>.py`` 的自检阶段模块。

    Load and cache the self-test stage module named ``testitem-<name>.py``.
    """
    if name in _TESTITEMS:
        return _TESTITEMS[name]

    module_path = SELFTEST_DIR / f"testitem-{name}.py"
    spec = importlib.util.spec_from_file_location(f"selftest_testitem_{name}", module_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Could not load self-test item: {module_path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    _TESTITEMS[name] = module
    return module


def append_check(
    checks: list[dict],
    name: str,
    path: str,
    required: bool,
    result: dict,
) -> dict:
    """将阶段结果加入检查列表，并返回可供清理阶段更新的报告项。

    Add a stage result to the checks and return its report entry for cleanup updates.
    """
    check = {"name": name, "path": path, "required": required, **result}
    record_test_completion(name.replace("_", " "), check)
    checks.append(check)
    return check


def announce_stage_result(
    name: str,
    result: dict,
    tts: ModuleType | None,
    mini: object | None = None,
) -> None:
    """用英语播报已完成阶段的成功或失败结果，并记录播报状态。

    Announce a completed stage's success or failure in English and record playback status.
    """
    passed = result.get("status") == "passed"
    if tts is None:
        result["result_announcement"] = {
            "status": "failed",
            "error": "Shared TTS module could not be loaded",
        }
        return

    try:
        announcement = tts.announce_test_result(name, passed, mini=mini)
    except Exception as exc:
        announcement = {
            "status": "failed",
            "error": f"{type(exc).__name__}: {exc}",
        }
    result["result_announcement"] = announcement


def append_announcement_check(checks: list[dict], stage_name: str, result: dict) -> dict:
    """把英语结果播报单独记为必需检查，保留原功能测试的真实结论。

    Record English result playback as a separate required check while preserving the
    underlying functional test's actual outcome.
    """
    announcement = result.get("result_announcement") or {
        "status": "failed",
        "error": "No result announcement was recorded",
    }
    errors = []
    if announcement.get("status") != "passed":
        errors.append(
            announcement.get("error", f"Could not announce {stage_name} test result")
        )
    stage_key = stage_name.casefold().replace(" ", "_")
    return append_check(
        checks,
        f"{stage_key}_result_announcement",
        "shared Piper TTS result announcement",
        True,
        {
            "status": "passed" if not errors else "failed",
            "announcement": announcement,
            "errors": errors,
        },
    )


def write_report(report: dict) -> None:
    """先写入同目录临时文件，再原子替换自检报告以避免留下半份 JSON。

    Write to a temporary file in the same directory, then atomically replace the report
    so an interrupted run cannot leave a partial JSON document.
    """
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=REPORT_PATH.parent,
            delete=False,
        ) as report_file:
            temporary_path = Path(report_file.name)
            json.dump(report, report_file, indent=2, ensure_ascii=False)
            report_file.write("\n")
        os.replace(temporary_path, REPORT_PATH)
    finally:
        if temporary_path is not None and temporary_path.exists():
            temporary_path.unlink()


def _failed_stage(error: str, *, skipped: bool = False) -> dict:
    """创建统一格式的失败阶段结果，并可标记阶段因前置失败而跳过。

    Create a consistently shaped failed-stage result and optionally mark it as skipped
    because a prerequisite failed.
    """
    result = {"status": "failed", "errors": [error]}
    if skipped:
        result["skipped"] = True
    return result


def _record_motion_cleanup(
    checks: list[dict],
    details: dict,
    motion_result: dict,
    motion_check: dict,
    cleanup_result: dict,
) -> None:
    """单独记录电机清理结果，避免事后改变已经播报的动作测试结论。

    Record motor cleanup as its own required check so cleanup cannot silently rewrite
    a motion result that was already announced to the operator.
    """
    global _POSE_CLEANUP_COMPLETE
    details["motion_cleanup"] = cleanup_result
    motion_result["cleanup"] = cleanup_result
    motion_check["cleanup"] = cleanup_result
    append_check(
        checks,
        "motor_cleanup",
        "ReachyMini.goto_sleep/disable_motors",
        True,
        cleanup_result,
    )
    if (
        cleanup_result.get("status") == "passed"
        or cleanup_result.get("motor_mode_after") == "disabled"
    ):
        _POSE_CLEANUP_COMPLETE = True


def _cleanup_startup_pose(startup_result: dict) -> dict:
    """在阶段跳过或意外异常时仍尝试收回启动时展开的头部并释放电机。

    If later stages are skipped or fail unexpectedly, still try to retract the head
    extended at startup and release motor torque.
    """
    if not startup_result.get("motors_may_have_changed"):
        return {
            "status": "passed",
            "parked_in_sleep_pose": False,
            "motor_mode_after": None,
            "errors": [],
            "not_required": True,
        }

    previous_cleanup = startup_result.get("startup_cleanup") or {}
    if previous_cleanup.get("motor_mode_after") == "disabled":
        return previous_cleanup

    try:
        from selftest_common import create_reachy_mini

        motion_module = load_testitem("motion")
        with create_reachy_mini() as cleanup_mini:
            return motion_module.cleanup_motion_test(cleanup_mini, startup_result)
    except Exception as exc:
        from selftest_common import set_global_motor_mode_disabled

        cleanup_result = {
            "status": "failed",
            "parked_in_sleep_pose": False,
            "motor_mode_after": None,
            "errors": [
                f"Could not reconnect to Reachy to park the head: {type(exc).__name__}: {exc}"
            ],
        }
        try:
            cleanup_result["motor_mode_after"] = set_global_motor_mode_disabled()
        except Exception as motor_exc:
            cleanup_result["errors"].append(
                f"REST motor-disable fallback failed: {type(motor_exc).__name__}: {motor_exc}"
            )
        return cleanup_result


def _run_motion_and_wifi_stages(
    checks: list[dict],
    details: dict,
    tts: ModuleType | None,
    may_run: bool,
    startup_result: dict,
) -> None:
    """执行动作和 Wi-Fi 播报，并保证最后的语音完成后再收回头部。

    Run the motion and Wi-Fi stages, keeping Reachy awake until all final speech has
    finished and then returning it to the sleep pose.
    """
    motion_module = None
    motion_result = None
    motion_check = None
    wifi_result = None
    wifi_check = None

    if not may_run:
        reason = "A required startup or earlier test stage did not pass"
        motion_result = _failed_stage(reason, skipped=True)
        details["motion_demo"] = motion_result
        motion_check = append_check(
            checks,
            "motion_emotion_and_sound_demo",
            "ReachyMini.goto_target/play_move/goto_sleep",
            True,
            motion_result,
        )
        announce_stage_result("Motion", motion_result, tts)
        motion_check.update(motion_result)
        append_announcement_check(checks, "Motion", motion_result)

        wifi_result = _failed_stage("The motion test was skipped", skipped=True)
        details["wifi_announcement"] = wifi_result
        wifi_check = append_check(
            checks,
            "wifi_connectivity_announcement",
            "/wifi/status, wireless IPv4/IPv6, Piper TTS",
            True,
            wifi_result,
        )
        announce_stage_result("Wi-Fi", wifi_result, tts)
        wifi_check.update(wifi_result)
        append_announcement_check(checks, "Wi-Fi", wifi_result)
        try:
            cleanup_result = _cleanup_startup_pose(startup_result)
        except Exception as exc:
            cleanup_result = {
                "status": "failed",
                "parked_in_sleep_pose": False,
                "motor_mode_after": None,
                "errors": [f"{type(exc).__name__}: {exc}"],
            }
        _record_motion_cleanup(
            checks, details, motion_result, motion_check, cleanup_result
        )
        return

    try:
        from selftest_common import create_reachy_mini

        motion_module = load_testitem("motion")
        wifi_module = load_testitem("wifi")
        with create_reachy_mini() as mini:
            try:
                try:
                    motion_result = motion_module.run_motion_test(
                        mini, startup_result=startup_result
                    )
                except Exception as exc:
                    motion_result = _failed_stage(f"{type(exc).__name__}: {exc}")
                details["motion_demo"] = motion_result
                motion_check = append_check(
                    checks,
                    "motion_emotion_and_sound_demo",
                    "ReachyMini.goto_target/play_move",
                    True,
                    motion_result,
                )
                announce_stage_result("Motion", motion_result, tts, mini=mini)
                motion_check.update(motion_result)
                motion_check["status"] = motion_result["status"]
                append_announcement_check(checks, "Motion", motion_result)

                try:
                    wifi_result = wifi_module.run_wifi_test(mini=mini)
                except Exception as exc:
                    wifi_result = _failed_stage(f"{type(exc).__name__}: {exc}")
                details["wifi_announcement"] = wifi_result
                wifi_check = append_check(
                    checks,
                    "wifi_connectivity_announcement",
                    "/wifi/status, wireless IPv4/IPv6, Piper TTS",
                    True,
                    wifi_result,
                )
                announce_stage_result("Wi-Fi", wifi_result, tts, mini=mini)
                wifi_check.update(wifi_result)
                wifi_check["status"] = wifi_result["status"]
                append_announcement_check(checks, "Wi-Fi", wifi_result)
            finally:
                previous_sigterm = signal.signal(signal.SIGTERM, signal.SIG_IGN)
                previous_sigint = signal.signal(signal.SIGINT, signal.SIG_IGN)
                try:
                    if motion_result is None:
                        motion_result = _failed_stage(
                            "The motion stage stopped before producing a result"
                        )
                        details["motion_demo"] = motion_result
                    if motion_check is None:
                        motion_check = append_check(
                            checks,
                            "motion_emotion_and_sound_demo",
                            "ReachyMini.goto_target/play_move",
                            True,
                            motion_result,
                        )
                    try:
                        cleanup_result = motion_module.cleanup_motion_test(
                            mini, startup_result
                        )
                    except BaseException as cleanup_exc:
                        cleanup_result = {
                            "status": "failed",
                            "parked_in_sleep_pose": False,
                            "motor_mode_after": None,
                            "errors": [
                                f"{type(cleanup_exc).__name__}: {cleanup_exc}"
                            ],
                        }
                    motion_result["parked_in_sleep_pose"] = cleanup_result.get(
                        "parked_in_sleep_pose", False
                    )
                    motion_result["motor_mode_after"] = cleanup_result.get(
                        "motor_mode_after"
                    )
                    _record_motion_cleanup(
                        checks, details, motion_result, motion_check, cleanup_result
                    )
                    motion_check["parked_in_sleep_pose"] = motion_result[
                        "parked_in_sleep_pose"
                    ]
                    motion_check["motor_mode_after"] = motion_result[
                        "motor_mode_after"
                    ]
                finally:
                    signal.signal(signal.SIGINT, previous_sigint)
                    signal.signal(signal.SIGTERM, previous_sigterm)
    except Exception as exc:
        error = f"{type(exc).__name__}: {exc}"
        session_result = {
            "status": "failed",
            "errors": [f"Reachy motion/Wi-Fi session failed: {error}"],
        }
        details["robot_session"] = session_result
        append_check(
            checks,
            "robot_session",
            "ReachyMini context and stage execution",
            True,
            session_result,
        )
        if motion_result is None:
            motion_result = _failed_stage(error)
            details["motion_demo"] = motion_result
            motion_check = append_check(
                checks,
                "motion_emotion_and_sound_demo",
                "ReachyMini.goto_target/play_move",
                True,
                motion_result,
            )
            announce_stage_result("Motion", motion_result, tts)
            motion_check.update(motion_result)
            append_announcement_check(checks, "Motion", motion_result)
        if wifi_result is None:
            wifi_result = _failed_stage(error)
            details["wifi_announcement"] = wifi_result
            wifi_check = append_check(
                checks,
                "wifi_connectivity_announcement",
                "/wifi/status, wireless IPv4/IPv6, Piper TTS",
                True,
                wifi_result,
            )
            announce_stage_result("Wi-Fi", wifi_result, tts)
            wifi_check.update(wifi_result)
            append_announcement_check(checks, "Wi-Fi", wifi_result)

    if "motion_cleanup" not in details:
        try:
            cleanup_result = _cleanup_startup_pose(startup_result)
        except Exception as cleanup_exc:
            cleanup_result = {
                "status": "failed",
                "parked_in_sleep_pose": False,
                "motor_mode_after": None,
                "errors": [f"{type(cleanup_exc).__name__}: {cleanup_exc}"],
            }
        if motion_result is None:
            motion_result = _failed_stage("Motion stage did not produce a result")
            details["motion_demo"] = motion_result
        if motion_check is None:
            motion_check = append_check(
                checks,
                "motion_emotion_and_sound_demo",
                "ReachyMini.goto_target/play_move",
                True,
                motion_result,
            )
        _record_motion_cleanup(
            checks, details, motion_result, motion_check, cleanup_result
        )


def _run_selftest(resources: ExitStack) -> int:
    """先展开头部，再运行各阶段并预合成问候语，最后写入 JSON 报告。

    Extend the head, run the stages while preparing greetings, and write the
    JSON report after cleanup.
    """
    started_at = datetime.now(timezone.utc).isoformat()
    checks: list[dict] = []
    details: dict = {}
    inventory = None
    global _ACTIVE_POSE_STATE, _ACTIVE_RUN, _REPORT_WRITTEN
    startup_result = {
        "status": "pending",
        "head_extended": False,
        "motors_may_have_changed": False,
        "motors_enabled": False,
        "errors": [],
    }
    _ACTIVE_POSE_STATE = startup_result
    _ACTIVE_RUN = {
        "started_at": started_at,
        "checks": checks,
        "details": details,
        "inventory": None,
    }
    try:
        import tts
    except Exception:
        tts = None

    try:
        motion_module = load_testitem("motion")
        motion_module.prepare_selftest_pose(startup_result)
    except Exception as exc:
        startup_result = _failed_stage(f"{type(exc).__name__}: {exc}")
    details["startup_pose"] = startup_result
    startup_check = append_check(
        checks,
        "startup_pose",
        "ReachyMini.enable_motors/wake_up before API checks",
        True,
        startup_result,
    )
    startup_check["status"] = startup_result.get("status", "failed")

    greeting_module = None
    greeting_preparation = None
    greeting_preparation_error = None
    if startup_result.get("status") == "passed" and startup_result.get("head_extended"):
        try:
            greeting_module = load_testitem("greeting")
            greeting_preparation = resources.enter_context(greeting_module.prepare_greetings())
            announce("Preparing Piper greetings in the background")
        except Exception as exc:
            greeting_preparation_error = f"{type(exc).__name__}: {exc}"
        try:
            api_checks, inventory = load_testitem("api").run_api_test()
            _ACTIVE_RUN["inventory"] = inventory
            checks.extend(api_checks)
            failed_api_checks = [
                check
                for check in api_checks
                if check["required"] and check["status"] == "failed"
            ]
            api_result = {
                "status": "failed" if failed_api_checks else "passed",
                "endpoint_checks": len(api_checks),
                "failed_required_checks": [check["name"] for check in failed_api_checks],
                "errors": [],
            }
        except Exception as exc:
            api_result = _failed_stage(f"{type(exc).__name__}: {exc}")
    else:
        api_result = _failed_stage(
            "API checks were skipped because the head did not extend successfully",
            skipped=True,
        )
    details["api_test"] = api_result
    api_check = append_check(
        checks,
        "api_test_item",
        "testitem-api.py",
        True,
        api_result,
    )
    announce_stage_result("API", api_result, tts)
    api_passed = api_result["status"] == "passed"
    api_check.update(api_result)
    append_announcement_check(checks, "API", api_result)

    try:
        camera_result = {
            "status": "passed",
            **load_testitem("camera").check_camera_frame(),
        }
    except Exception as exc:
        camera_result = _failed_stage(f"{type(exc).__name__}: {exc}")
    details["camera_frame"] = camera_result
    camera_check = append_check(
        checks,
        "camera_frame",
        "ReachyMini.media.get_frame",
        True,
        camera_result,
    )
    announce("Camera check finished; announcing its result")
    announce_stage_result("Camera", camera_result, tts)
    camera_check.update(camera_result)
    append_announcement_check(checks, "Camera", camera_result)

    greeting_may_run = api_passed and camera_result["status"] == "passed"
    if greeting_may_run:
        if greeting_preparation is None:
            greeting_result = _failed_stage(
                greeting_preparation_error or "Piper greeting preparation did not start"
            )
        else:
            try:
                greeting_result = greeting_module.run_greeting_test(*greeting_preparation)
            except Exception as exc:
                greeting_result = _failed_stage(f"{type(exc).__name__}: {exc}")
    else:
        greeting_result = _failed_stage(
            "A required API or camera stage did not pass",
            skipped=True,
        )
    details["welcome_speech"] = greeting_result
    greeting_check = append_check(
        checks,
        "welcome_speech",
        "Piper ONNX / shared TTS",
        True,
        greeting_result,
    )
    announce_stage_result("Greeting", greeting_result, tts)
    greeting_check.update(greeting_result)
    append_announcement_check(checks, "Greeting", greeting_result)

    _run_motion_and_wifi_stages(
        checks,
        details,
        tts,
        may_run=(
            startup_result.get("status") == "passed"
            and greeting_result["status"] == "passed"
        ),
        startup_result=startup_result,
    )

    failed_required = sum(
        check.get("required") and check.get("status") == "failed" for check in checks
    )
    daemon_check = next(
        (check for check in checks if check.get("name") == "daemon_status"), {}
    )
    motion_result = details.get("motion_demo") or {}
    cleanup_result = details.get("motion_cleanup") or {}
    report = {
        "started_at": started_at,
        "daemon_url": DAEMON_URL,
        "daemon_version": daemon_check.get("daemon_version"),
        "motor_control_mode": daemon_check.get("motor_control_mode"),
        "motor_control_mode_after": cleanup_result.get("motor_mode_after")
        or motion_result.get("motor_mode_after"),
        "status": "passed" if failed_required == 0 else "failed",
        "summary": {
            "checks": len(checks),
            "passed": sum(check.get("status") == "passed" for check in checks),
            "warnings": sum(check.get("status") == "warning" for check in checks),
            "failed_required": failed_required,
        },
        "api_inventory": inventory,
        "details": details,
        "checks": checks,
    }

    try:
        write_report(report)
    except OSError as exc:
        print(f"Could not write self-test report: {exc}", file=sys.stderr)
        return 1
    _ACTIVE_RUN["report"] = report
    _REPORT_WRITTEN = True

    return 0 if report["status"] == "passed" else 1


def main() -> int:
    """运行完整自检，并确保正常退出、异常或 SIGTERM 都进入同步清理。

    Run the full self-test and guarantee synchronous cleanup on normal return,
    exceptions, or SIGTERM.
    """
    global _ACTIVE_POSE_STATE, _ACTIVE_RUN, _POSE_CLEANUP_COMPLETE, _REPORT_WRITTEN
    _ACTIVE_POSE_STATE = None
    _ACTIVE_RUN = None
    _POSE_CLEANUP_COMPLETE = False
    _REPORT_WRITTEN = False
    signal.signal(signal.SIGTERM, _handle_termination)
    with ExitStack() as resources:
        try:
            run_result = _run_selftest(resources)
        finally:
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            signal.signal(signal.SIGINT, signal.SIG_IGN)
            _finalize_run()
    report = _ACTIVE_RUN.get("report") if _ACTIVE_RUN else None
    if isinstance(report, dict):
        print(json.dumps(report, indent=2, ensure_ascii=False))
        print(f"Self-test report: {REPORT_PATH}")
        return 0 if report.get("status") == "passed" else 1
    return run_result


if __name__ == "__main__":
    raise SystemExit(main())
