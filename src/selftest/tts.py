"""封装 Piper 播放、音量设置和各自检阶段的英语结果播报。

Wrap Piper playback, speaker-volume setup, and English result announcements for every
self-test stage.
"""

from __future__ import annotations

import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from functools import partial
from pathlib import Path
from typing import Callable, Iterator

_VOLUME_CONFIRMED = False
SpeechMessage = str | tuple[str, dict]
PreparedSpeech = list[tuple[dict, Callable[[], tuple[Path, float]] | None]]
GREETING_SYNTHESIS_WORKERS = 2


def set_speaker_volume_to_max() -> int:
    """将 Reachy 扬声器音量设为最大，并记录已验证状态以避免重复设置。

    Set Reachy's speaker volume to maximum and remember the verified state to avoid
    repeating the setting request.
    """
    global _VOLUME_CONFIRMED
    from selftest_common import set_speaker_volume_to_max as set_volume

    volume = set_volume()
    _VOLUME_CONFIRMED = True
    return volume


def _english_voice() -> dict:
    """优先选择配置中的英语声音；若缺失，则使用已安装的首个英语声音。

    Prefer the configured English voice and fall back to the first installed English
    voice when the active greeting configuration has none.
    """
    import piper_tts

    try:
        speech_plan = piper_tts.load_speech_plan()
    except Exception:
        speech_plan = {"speeches": []}
    for speech in speech_plan["speeches"]:
        if speech["language"].casefold().startswith("en"):
            return speech["voice"]

    if piper_tts.MODELS_DIR.is_dir():
        for language_dir in sorted(piper_tts.MODELS_DIR.iterdir()):
            if language_dir.is_dir() and language_dir.name.casefold().startswith("en"):
                voices = piper_tts._available_voices(language_dir.name)
                if voices:
                    return voices[0]
    raise FileNotFoundError(
        "No English Piper voice is installed; run ./voice_model.sh -defaults."
    )


def _prepare_wav(text: str, voice: dict, path: Path) -> tuple[Path, float]:
    """在线程中仅合成音频并记录耗时；设备播放留在调用线程。

    Synthesize audio on the worker and record its duration. The calling thread
    owns device playback.
    """
    from piper_tts import synthesize_speech

    started = time.monotonic()
    synthesize_speech(text, voice, path)
    return path, round(time.monotonic() - started, 3)


@contextmanager
def prepare_speech(
    messages: list[SpeechMessage], *, background: bool = False
) -> Iterator[PreparedSpeech]:
    """准备逐条合成任务和临时目录，可选用有并发上限的后台线程池提早合成。

    Prepare ordered synthesis tasks and their temporary directory, with the
    option to start synthesis early on a bounded background worker pool.
    """
    needs_default_voice = any(isinstance(item, str) for item in messages)
    default_voice = _english_voice() if needs_default_voice else None
    with ExitStack() as resources:
        directory = resources.enter_context(
            tempfile.TemporaryDirectory(prefix="reachy-selftest-piper-")
        )
        worker = None
        if background:
            worker = ThreadPoolExecutor(
                max_workers=GREETING_SYNTHESIS_WORKERS,
                thread_name_prefix="selftest-piper",
            )
            resources.callback(worker.shutdown, wait=True, cancel_futures=True)
        prepared: PreparedSpeech = []
        for index, message in enumerate(messages):
            if isinstance(message, str):
                text, voice = message, default_voice
            elif (
                isinstance(message, tuple)
                and len(message) == 2
                and isinstance(message[0], str)
                and isinstance(message[1], dict)
            ):
                text, voice = message
            else:
                prepared.append(({
                    "status": "failed",
                    "text": str(message),
                    "error": "Expected text or a (text, voice) pair",
                }, None))
                continue

            item = {"status": "pending", "text": text, "voice": voice["name"]}
            path = Path(directory) / f"{index}.wav"
            synthesize = partial(_prepare_wav, text, voice, path)
            resolve = worker.submit(synthesize).result if worker is not None else synthesize
            prepared.append((item, resolve))
        yield prepared


def play_prepared_speech(prepared: PreparedSpeech, mini: object | None = None) -> list[dict]:
    """沿用现有设备连接或打开一次媒体连接，按队列顺序逐条播放。

    Reuse the existing device connection or open one media session, then play
    each entry in queue order.
    """
    try:
        if any(resolve is not None for _, resolve in prepared):
            if mini is None:
                from selftest_common import create_reachy_mini

                with create_reachy_mini() as connected_mini:
                    _play_prepared(prepared, connected_mini)
            else:
                _play_prepared(prepared, mini)
    except Exception as exc:
        for item, _ in prepared:
            if item["status"] == "pending":
                item["status"] = "failed"
                item["error"] = f"{type(exc).__name__}: {exc}"
    return [item for item, _ in prepared]


def _play_prepared(prepared: PreparedSpeech, mini: object) -> None:
    """每句合成完成就播放，单句失败时仍继续等待并播放后续语句。

    Play each entry as soon as its synthesis completes and continue with later
    entries if one fails.
    """
    from piper_tts import play_wav
    from selftest_common import record_test_completion

    for item, resolve in prepared:
        if resolve is None:
            continue
        wav_path = None
        try:
            wait_started = time.monotonic()
            wav_path, synthesis_seconds = resolve()
            item["synthesis_seconds"] = synthesis_seconds
            item["synthesis_wait_seconds"] = round(time.monotonic() - wait_started, 3)
            play_wav(wav_path, mini)
            item["status"] = "passed"
        except Exception as exc:
            item["status"] = "failed"
            item["error"] = f"{type(exc).__name__}: {exc}"
        finally:
            if wav_path is not None:
                wav_path.unlink(missing_ok=True)
        language = item.get("language")
        if language:
            record_test_completion(f"{language} greeting", item)


def speak_many(messages: list[SpeechMessage], mini: object | None = None) -> list[dict]:
    """按序合成和播放一组句子，并在结束时清理临时文件。

    Synthesize and play a group of sentences in order, then remove the temporary files.
    """
    with prepare_speech(messages) as prepared:
        return play_prepared_speech(prepared, mini)


def speak(text: str, voice: dict | None = None, mini: object | None = None) -> dict:
    """使用指定声音或默认英语声音播放一句话，并返回单条播放结果。

    Play one sentence with the selected voice or the default English voice and return
    its playback result.
    """
    message = text if voice is None else (text, voice)
    return speak_many([message], mini=mini)[0]


def announce_test_result(
    test_name: str,
    passed: bool,
    mini: object | None = None,
) -> dict:
    """用英语播报阶段的 OK/failed 结果，必要时先恢复已验证的最大音量。

    Announce the stage's OK/failed result in English, restoring the verified maximum
    speaker volume first when needed.
    """
    global _VOLUME_CONFIRMED
    volume_error = None
    if not _VOLUME_CONFIRMED:
        try:
            set_speaker_volume_to_max()
        except Exception as exc:
            volume_error = f"{type(exc).__name__}: {exc}"

    message = f"{test_name} test {'OK' if passed else 'failed'}."
    try:
        spoken = speak(message, mini=mini)
    except Exception as exc:
        spoken = {"status": "failed", "text": message, "error": f"{type(exc).__name__}: {exc}"}

    if volume_error is not None:
        return {
            "status": "failed",
            "text": message,
            "error": f"Could not set speaker volume: {volume_error}",
            "speech": spoken,
        }
    return {"status": spoken["status"], "text": message, **spoken}
