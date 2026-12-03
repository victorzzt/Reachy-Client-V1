"""封装 Piper 播放、音量设置和各自检阶段的英语结果播报。

Wrap Piper playback, speaker-volume setup, and English result announcements for every
self-test stage.
"""

from __future__ import annotations


_VOLUME_CONFIRMED = False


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


def speak_many(
    messages: list[str | tuple[str, dict]],
    mini: object | None = None,
) -> list[dict]:
    """先合成一组句子，再按序播放并清理每个 WAV 临时目录。

    Synthesize a group of sentences first, play them in order, and clean up every WAV
    temporary directory afterward.
    """
    from piper_tts import create_temporary_wav, play_wav

    results = []
    prepared = []
    tempdirs = []
    default_voice = None
    needs_default_voice = any(isinstance(message, str) for message in messages)
    if needs_default_voice:
        default_voice = _english_voice()

    try:
        for message in messages:
            if isinstance(message, str):
                text = message
                voice = default_voice
            elif (
                isinstance(message, tuple)
                and len(message) == 2
                and isinstance(message[0], str)
                and isinstance(message[1], dict)
            ):
                text, voice = message
            else:
                results.append(
                    {
                        "status": "failed",
                        "text": str(message),
                        "error": "Expected text or a (text, voice) pair",
                    }
                )
                continue

            item = {"status": "pending", "text": text, "voice": voice["name"]}
            results.append(item)
            try:
                tempdir, wav_path = create_temporary_wav(text, voice)
                tempdirs.append(tempdir)
                prepared.append((item, wav_path))
            except Exception as exc:
                item["status"] = "failed"
                item["error"] = f"{type(exc).__name__}: {exc}"

        pending = [(item, path) for item, path in prepared]
        if pending:
            try:
                if mini is None:
                    from selftest_common import create_reachy_mini

                    with create_reachy_mini() as connected_mini:
                        _play_prepared(pending, connected_mini)
                else:
                    _play_prepared(pending, mini)
            except Exception as exc:
                for item, _ in pending:
                    if item["status"] == "pending":
                        item["status"] = "failed"
                        item["error"] = f"{type(exc).__name__}: {exc}"
    finally:
        for tempdir in tempdirs:
            tempdir.cleanup()

    return results


def _play_prepared(prepared: list[tuple[dict, object]], mini: object) -> None:
    """逐个播放已合成的 WAV；单条失败时记录错误并继续处理后续语句。

    Play each synthesized WAV in order, recording individual failures while continuing
    with later sentences.
    """
    from piper_tts import play_wav

    for item, wav_path in prepared:
        try:
            play_wav(wav_path, mini)
            item["status"] = "passed"
        except Exception as exc:
            item["status"] = "failed"
            item["error"] = f"{type(exc).__name__}: {exc}"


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
