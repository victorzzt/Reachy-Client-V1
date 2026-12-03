"""第三阶段：将扬声器音量调至最大并逐条播放配置的 Piper 问候语。

Stage three raises the speaker volume to maximum and plays every configured Piper greeting.
"""

from __future__ import annotations

from selftest_common import announce
from tts import set_speaker_volume_to_max, speak_many


def run_greeting_test() -> dict:
    """加载当前语音配置，准备所有问候语并汇总逐条播放结果。

    Load the active voice configuration, prepare every greeting, and collect its
    individual playback result.
    """
    result = {
        "status": "failed",
        "speaker_volume": None,
        "config": None,
        "uses_local_config": None,
        "speeches": [],
        "errors": [],
    }
    try:
        from piper_tts import load_speech_plan

        result["speaker_volume"] = set_speaker_volume_to_max()
        speech_plan = load_speech_plan()
        result["config"] = speech_plan["config_path"]
        result["uses_local_config"] = speech_plan["uses_local_config"]

        for speech in speech_plan["speeches"]:
            voice = speech["voice"]
            speech_result = {
                "status": "pending",
                "language": speech["language"],
                "voice": voice["name"],
                "model": voice["model"],
                "text": speech["text"],
            }
            result["speeches"].append(speech_result)
        speech_results = speak_many(
            [(speech["text"], speech["voice"]) for speech in speech_plan["speeches"]]
        )
        for speech, speech_result, tts_result in zip(
            speech_plan["speeches"], result["speeches"], speech_results
        ):
            speech_result["status"] = tts_result["status"]
            announce(
                f"Piper {speech['language']} greeting "
                f"{'completed' if tts_result['status'] == 'passed' else 'failed'}"
            )
            if tts_result["status"] != "passed":
                speech_result["error"] = tts_result.get("error", "Piper playback failed")
                result["errors"].append(
                    f"Piper {speech['language']} greeting failed: "
                    f"{speech_result['error']}"
                )

        if not result["errors"] and all(
            speech["status"] == "passed" for speech in result["speeches"]
        ):
            result["status"] = "passed"
    except Exception as exc:
        error = f"{type(exc).__name__}: {exc}"
        result["errors"].append(f"Piper greeting stage failed: {error}")
        for speech in result["speeches"]:
            if speech["status"] == "pending":
                speech["status"] = "failed"
                speech["error"] = error

    if result["status"] == "passed":
        announce("All configured Piper greetings completed")
    else:
        announce("Piper greeting stage failed; see the JSON report")
    return result
