"""第四阶段：轻柔地活动 Reachy 并播放已缓存的表情音效。

Stage four gently moves Reachy and plays the cached expression sound clips.
"""

from __future__ import annotations

import math
import signal

import numpy as np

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
                # 趁启动连接仍可用时清理。外层会继续使用本轮收头标记。
                #
                # Clean up while the startup connection is live. The runner will
                # reuse this run's sleep command flag.
                previous_sigterm = signal.signal(signal.SIGTERM, signal.SIG_IGN)
                previous_sigint = signal.signal(signal.SIGINT, signal.SIG_IGN)
                try:
                    result["startup_cleanup"] = cleanup_motion_test(mini, result)
                finally:
                    signal.signal(signal.SIGINT, previous_sigint)
                    signal.signal(signal.SIGTERM, previous_sigterm)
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


def _measure_sleep_pose(mini: object, cleanup: dict, when: str) -> bool:
    """用 SDK 收头时实际下发的头部位姿和天线角度核验终点，并记录实测值。

    Verify the endpoint against the head pose and antenna angles the SDK actually
    commands for sleep, and record the measurements.
    """
    from reachy_mini.reachy_mini import (
        SLEEP_ANTENNAS_JOINT_POSITIONS,
        SLEEP_HEAD_POSE,
    )

    head_pose = np.asarray(mini.get_current_head_pose(), dtype=float)
    head_joints, antenna_joints = mini.get_current_joint_positions()
    cleanup[f"head_joint_positions_{when}"] = [float(value) for value in head_joints]
    cleanup[f"antenna_joint_positions_{when}"] = [float(value) for value in antenna_joints]
    if head_pose.shape != (4, 4) or not np.isfinite(head_pose).all():
        raise ValueError("Reachy returned an invalid head pose")
    cleanup[f"head_pose_{when}"] = head_pose.tolist()

    translation_error = float(np.linalg.norm(head_pose[:3, 3] - SLEEP_HEAD_POSE[:3, 3]))
    relative_rotation = SLEEP_HEAD_POSE[:3, :3].T @ head_pose[:3, :3]
    rotation_error = math.acos(
        float(np.clip((np.trace(relative_rotation) - 1.0) / 2.0, -1.0, 1.0))
    )
    cleanup[f"head_translation_error_m_{when}"] = translation_error
    cleanup[f"head_rotation_error_rad_{when}"] = rotation_error
    return (
        translation_error <= 0.010
        and rotation_error <= 0.15
        and len(antenna_joints) == len(SLEEP_ANTENNAS_JOINT_POSITIONS)
        and all(
            math.isfinite(float(actual))
            and abs(float(actual) - target) <= 0.15
            for actual, target in zip(antenna_joints, SLEEP_ANTENNAS_JOINT_POSITIONS)
        )
    )


def cleanup_motion_test(mini: object, pose_state: dict) -> dict:
    """所有语音结束后最多发出一次收头指令，核验姿态并禁用电机。

    After all speech, issue at most one sleep movement, verify the pose, and
    disable the motors.
    """
    cleanup = {
        "status": "passed",
        "parked_in_sleep_pose": False,
        "sleep_pose_verified": False,
        "motor_mode_after": None,
        "errors": [],
    }
    if not pose_state.get("motors_may_have_changed"):
        cleanup["not_required"] = True
        return cleanup

    try:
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

        should_park = bool(
            pose_state.get("motors_enabled") or pose_state.get("head_extended")
        )
        try:
            parked = _measure_sleep_pose(mini, cleanup, "before")
        except Exception as exc:
            parked = False
            cleanup["pose_read_before_error"] = f"{type(exc).__name__}: {exc}"
        # 在发出指令前记账。超时或中断后，清理可以再次核验并禁用电机。
        #
        # Mark the command before sending it. Cleanup after a timeout or interruption
        # can verify the pose again and release motor torque.
        if not parked and motor_mode == "enabled" and not pose_state.get("sleep_command_sent"):
            try:
                announce("Returning Reachy to the sleep pose")
            except OSError:
                pass
            pose_state["sleep_command_sent"] = True
            mini.goto_sleep()
            parked = _measure_sleep_pose(mini, cleanup, "after")
        cleanup["sleep_pose_verified"] = parked
        cleanup["parked_in_sleep_pose"] = parked
        if not parked and (should_park or pose_state.get("sleep_command_sent")):
            cleanup["errors"].append("Reachy did not reach the verified sleep pose")
        elif not parked:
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
        pose_state.get("motors_enabled") or pose_state.get("head_extended")
    ) and not cleanup["parked_in_sleep_pose"]:
        cleanup["status"] = "failed"
    if cleanup["errors"]:
        cleanup["status"] = "failed"
    return cleanup
