"""第三阶段：将扬声器音量调至最大并逐条播放配置的 Piper 问候语。

Stage three raises the speaker volume to maximum and plays every configured Piper greeting.
"""

from __future__ import annotations

from contextlib import contextmanager
from typing import Iterator

from selftest_common import announce
from tts import PreparedSpeech, play_prepared_speech, prepare_speech, set_speaker_volume_to_max


@contextmanager
def prepare_greetings() -> Iterator[tuple[dict, PreparedSpeech]]:
    """读取本轮问候语配置，让 Piper 在 API 和相机阶段后台合成音频。

    Read the run's greeting configuration and let Piper synthesize the audio
    in the background during the API and camera stages.
    """
    from piper_tts import load_speech_plan

    plan = load_speech_plan()
    messages = [(speech["text"], speech["voice"]) for speech in plan["speeches"]]
    with prepare_speech(messages, background=True) as prepared:
        yield plan, prepared


def run_greeting_test(speech_plan: dict, prepared: PreparedSpeech) -> dict:
    """音量确认后按语言顺序播放，记录每条语音的合成耗时与实际等待时间。

    Once the volume is verified, play the greetings in language order and record
    each greeting's synthesis time and time spent waiting for the audio.
    """
    result = {
        "status": "failed",
        "speaker_volume": None,
        "config": speech_plan["config_path"],
        "uses_local_config": speech_plan["uses_local_config"],
        "speeches": [],
        "errors": [],
    }
    try:
        result["speaker_volume"] = set_speaker_volume_to_max()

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
        for speech_result, (prepared_item, _) in zip(result["speeches"], prepared):
            prepared_item["language"] = speech_result["language"]
            prepared_item["voice"] = speech_result["voice"]
        announce("Playing Piper greetings as their audio becomes ready")
        speech_results = play_prepared_speech(prepared)
        for speech_result, tts_result in zip(result["speeches"], speech_results):
            speech_result.update(tts_result)
            if tts_result["status"] != "passed":
                speech_result["error"] = tts_result.get("error", "Piper playback failed")
                result["errors"].append(
                    f"Piper {speech_result['language']} greeting failed: "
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
