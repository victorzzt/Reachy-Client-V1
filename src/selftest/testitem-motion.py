"""第四阶段：轻柔地活动 Reachy 并播放已缓存的表情音效。

Stage four gently moves Reachy and plays the cached expression sound clips.
"""

from __future__ import annotations

import math

from selftest_common import (
    announce,
    create_reachy_mini,
    get_json,
    set_global_motor_mode_disabled,
)


EMOTIONS_DATASET = "pollen-robotics/reachy-mini-emotions-library"
EMOTION_NAMES = ("cheerful1", "loving1", "laughing1")


def prepare_selftest_pose(result: dict | None = None) -> dict:
    """在 API 自检前启用电机并展开头部，让机器人及时呈现已启动状态。

    Enable the motors and extend Reachy's head before API checks so the robot visibly
    appears awake as soon as the self-test begins.
    """
    if result is None:
        result = {
            "status": "failed",
            "head_extended": False,
            "motors_may_have_changed": False,
            "motors_enabled": False,
            "errors": [],
        }
    try:
        with create_reachy_mini() as mini:
            try:
                result["motors_may_have_changed"] = True
                mini.enable_motors()
                result["motors_enabled"] = True
                announce("Extending the head before API checks")
                mini.wake_up()
                result["head_extended"] = True
            except BaseException:
                # Release the motors on SIGTERM/KeyboardInterrupt while this client is alive.
                result["startup_cleanup"] = cleanup_motion_test(mini, result)
                raise
        result["status"] = "passed"
    except Exception as exc:
        result["status"] = "failed"
        result["errors"].append(
            f"Could not extend Reachy's head before API checks: {type(exc).__name__}: {exc}"
        )
    return result


def run_motion_test(mini: object, startup_result: dict | None = None) -> dict:
    """轻柔活动头部、身体和天线；动作完成后由总控程序负责清理。

    Gently move the head, body, and antennas; the runner performs cleanup after all
    later speech stages have finished.
    """
    from reachy_mini.motion.recorded_move import RecordedMoves
    from reachy_mini.utils import create_head_pose

    result = {
        "status": "failed",
        "warmup_moves": [],
        "expressions": [],
        "sound_effects": [],
        "motors_may_have_changed": bool(
            startup_result and startup_result.get("motors_may_have_changed")
        ),
        "motors_enabled": bool(startup_result and startup_result.get("motors_enabled")),
        "errors": [],
    }

    try:
        emotion_library = RecordedMoves(EMOTIONS_DATASET)
        emotion_moves = []
        for emotion_name in EMOTION_NAMES:
            emotion = emotion_library.get(emotion_name)
            if emotion.sound_path is None or not emotion.sound_path.is_file():
                raise RuntimeError(f"Emotion {emotion_name} has no cached sound effect")
            emotion_moves.append(emotion)

        announce("Starting gentle movement and expression/audio check")
        if startup_result and startup_result.get("head_extended"):
            announce("Robot was already awake before API checks")
        else:
            result["motors_may_have_changed"] = True
            mini.enable_motors()
            result["motors_enabled"] = True
            mini.wake_up()
        result["warmup_moves"].append("wake_up")
        announce("Robot is awake; moving head, body, and antennas")

        poses = (
            ("look_left", -10.0, -8.0, 3.0, -4.0, 30.0, 18.0),
            ("look_right", 10.0, 8.0, -3.0, 4.0, 18.0, 30.0),
            ("center", 0.0, 0.0, 0.0, 0.0, 20.0, 20.0),
        )
        for (
            name,
            body_yaw,
            head_yaw,
            pitch,
            roll,
            left_antenna,
            right_antenna,
        ) in poses:
            mini.goto_target(
                head=create_head_pose(
                    pitch=math.radians(pitch),
                    yaw=math.radians(head_yaw),
                    roll=math.radians(roll),
                    degrees=False,
                    mm=False,
                ),
                antennas=[
                    math.radians(left_antenna),
                    math.radians(right_antenna),
                ],
                body_yaw=math.radians(body_yaw),
                duration=0.8,
            )
            result["warmup_moves"].append(name)
            announce(f"Completed movement: {name}")

        for emotion_name, emotion in zip(EMOTION_NAMES, emotion_moves):
            announce(f"Playing expression and sound: {emotion_name}")
            mini.play_move(emotion, initial_goto_duration=0.5)
            result["expressions"].append(
                {
                    "name": emotion_name,
                    "duration_seconds": round(emotion.duration, 2),
                }
            )
            result["sound_effects"].append(emotion.sound_path.name)
        announce("All expressions and sound effects completed")
    except Exception as exc:
        result["errors"].append(
            f"Motion or expression failed: {type(exc).__name__}: {exc}"
        )

    complete_sequence = (
        len(result["warmup_moves"]) == 4
        and len(result["expressions"]) == len(EMOTION_NAMES)
        and result["motors_enabled"]
    )
    if complete_sequence and not result["errors"]:
        result["status"] = "passed"
    return result


def _positions_match_sleep_pose(head_positions: list[float], antenna_positions: list[float]) -> bool:
    """将实测关节位置与 Reachy SDK 的睡眠姿态目标逐关节比较。

    Compare measured joint positions with the Reachy SDK sleep-pose target joint by
    joint.
    """
    from reachy_mini.reachy_mini import (
        SLEEP_ANTENNAS_JOINT_POSITIONS,
        SLEEP_HEAD_JOINT_POSITIONS,
    )

    tolerance_radians = 0.15
    return (
        len(head_positions) == len(SLEEP_HEAD_JOINT_POSITIONS)
        and len(antenna_positions) == len(SLEEP_ANTENNAS_JOINT_POSITIONS)
        and all(
            math.isfinite(float(actual))
            and abs(float(actual) - float(target)) <= tolerance_radians
            for actual, target in zip(head_positions, SLEEP_HEAD_JOINT_POSITIONS)
        )
        and all(
            math.isfinite(float(actual))
            and abs(float(actual) - float(target)) <= tolerance_radians
            for actual, target in zip(
                antenna_positions, SLEEP_ANTENNAS_JOINT_POSITIONS
            )
        )
    )


def cleanup_motion_test(mini: object, motion_result: dict) -> dict:
    """完成所有语音后让 Reachy 回到睡眠姿态，并确认电机已禁用。

    Return Reachy to its sleep pose after all speech and verify that motor torque is
    disabled.
    """
    cleanup = {
        "status": "passed",
        "parked_in_sleep_pose": False,
        "sleep_pose_verified": False,
        "motor_mode_after": None,
        "errors": [],
    }
    if not motion_result.get("motors_may_have_changed"):
        cleanup["not_required"] = True
        return cleanup

    try:
        announce("Checking the sleep pose and disabling motors")
        status_code, motor_status = get_json("/api/motors/status")
        if (
            not 200 <= status_code < 300
            or not isinstance(motor_status, dict)
            or motor_status.get("mode") not in {"enabled", "disabled"}
        ):
            raise RuntimeError(
                f"Could not confirm the current motor mode: {motor_status!r}"
            )
        motor_mode = motor_status["mode"]
        cleanup["motor_mode_before"] = motor_mode

        head_before, antennas_before = mini.get_current_joint_positions()
        cleanup["head_joint_positions_before"] = [float(v) for v in head_before]
        cleanup["antenna_joint_positions_before"] = [
            float(v) for v in antennas_before
        ]
        should_park = bool(
            motion_result.get("motors_enabled") or motion_result.get("head_extended")
        )
        already_parked = _positions_match_sleep_pose(head_before, antennas_before)
        if already_parked:
            cleanup["parked_in_sleep_pose"] = True
            cleanup["sleep_pose_verified"] = True
        elif motor_mode == "disabled" and should_park:
            announce("Re-enabling motors for a verified sleep-pose retry")
            mini.enable_motors()
            motor_mode = "enabled"

        if not already_parked and motor_mode == "enabled":
            mini.goto_sleep()
            head_after, antennas_after = mini.get_current_joint_positions()
            cleanup["head_joint_positions_after"] = [float(v) for v in head_after]
            cleanup["antenna_joint_positions_after"] = [
                float(v) for v in antennas_after
            ]
            cleanup["sleep_pose_verified"] = _positions_match_sleep_pose(
                head_after, antennas_after
            )
            cleanup["parked_in_sleep_pose"] = cleanup["sleep_pose_verified"]
            if not cleanup["sleep_pose_verified"]:
                cleanup["errors"].append(
                    "Reachy did not reach the verified sleep-pose joint positions"
                )
        elif not already_parked and not should_park:
            cleanup["not_required"] = True
    except Exception as exc:
        cleanup["errors"].append(
            f"Could not verify or reach the sleep pose: {type(exc).__name__}: {exc}"
        )
    finally:
        try:
            mini.disable_motors()
        except Exception as exc:
            cleanup["errors"].append(
                f"Could not release motor torque: {type(exc).__name__}: {exc}"
            )
        finally:
            try:
                cleanup["motor_mode_after"] = set_global_motor_mode_disabled()
            except Exception as exc:
                cleanup["errors"].append(
                    f"Could not verify disabled motor mode: {type(exc).__name__}: {exc}"
                )

    if cleanup["motor_mode_after"] != "disabled":
        cleanup["status"] = "failed"
    if (
        motion_result.get("motors_enabled") or motion_result.get("head_extended")
    ) and not cleanup["parked_in_sleep_pose"]:
        cleanup["status"] = "failed"
    if cleanup["errors"]:
        cleanup["status"] = "failed"
    return cleanup
