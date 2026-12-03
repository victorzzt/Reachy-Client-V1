#!/usr/bin/env python3
"""管理 Piper 声音选择、ONNX 语音合成和 Reachy 扬声器播放。

Manage Piper voice selection, ONNX speech synthesis, and Reachy speaker playback.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
from contextlib import contextmanager, nullcontext
from pathlib import Path
from typing import Iterator
from urllib.request import Request, urlopen

import numpy as np


SELFTEST_DIR = Path(__file__).resolve().parent
MODELS_DIR = SELFTEST_DIR / "models"
RUNTIME_DIR = SELFTEST_DIR / "runtime"
RUNTIME_ACTIVE_DIR = RUNTIME_DIR / "current"
RUNTIME_LOCK = SELFTEST_DIR / ".runtime-activation.lock"
VOICE_MODEL_LOCK = MODELS_DIR.resolve().parent / ".voice-model-install.lock"
G2PW_LOCK = SELFTEST_DIR / ".g2pw-data.lock"
PIPER_DATA_DIR = MODELS_DIR / ".piper-data"
G2PW_MODEL_DIR = PIPER_DATA_DIR / "g2pW"
G2PW_REVISION = "0d8f505885b1fd426191b9d09d9b38f4e11408a0"
G2PW_ARCHIVE_SIZE = 112_991_734
G2PW_ARCHIVE_SHA256 = "252c6f561c11014fbb243d70aec993a816d82109887b91edcda0261ab9967060"
G2PW_ARCHIVE_URL = (
    "https://huggingface.co/datasets/rhasspy/piper-checkpoints/resolve/"
    f"{G2PW_REVISION}/zh/zh_CN/_resources/g2pw.tar.gz?download=true"
)
VOICE_CONFIG = SELFTEST_DIR / ".env"
VOICE_CONFIG_EXAMPLE = SELFTEST_DIR / ".env.example"


@contextmanager
def _shared_file_lock(lock_path: Path) -> Iterator[None]:
    """在读取共享模型或 runtime 时与安装脚本的独占锁协调。

    Coordinate shared model/runtime reads with the installer scripts' exclusive locks.
    """
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_SH)
        try:
            yield
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def _active_runtime_dir() -> Path:
    """返回原子切换的 runtime 版本，或兼容现有的旧版 runtime 目录。

    Return the atomically switched runtime version, or the legacy runtime directory
    when no version pointer exists yet.
    """
    return RUNTIME_ACTIVE_DIR if RUNTIME_ACTIVE_DIR.is_dir() else RUNTIME_DIR


@contextmanager
def _exclusive_file_lock(lock_path: Path) -> Iterator[None]:
    """在更新 G2PW 缓存时与合成进程串行，避免读到半成品。

    Serialize G2PW cache updates so synthesis never observes a partial extraction.
    """
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def _sha256_file(path: Path) -> str:
    """分块计算缓存文件摘要，避免一次性将模型文件读入内存。

    Hash a cache file in chunks without loading a model-sized file into memory.
    """
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while block := source.read(1024 * 1024):
            digest.update(block)
    return digest.hexdigest()


def _verify_g2pw_cache() -> bool:
    """按已记录的摘要验证 G2PW 缓存文件，尤其是 Piper 会执行的 config.py。

    Verify cached G2PW files against their recorded hashes, including the config.py
    file that Piper imports as Python code.
    """
    manifest_path = G2PW_MODEL_DIR / ".selftest-integrity.json"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return False
    if (
        not isinstance(manifest, dict)
        or manifest.get("archive_sha256") != G2PW_ARCHIVE_SHA256
        or not isinstance(manifest.get("files"), dict)
    ):
        return False
    for relative_path, expected_digest in manifest["files"].items():
        try:
            path = (G2PW_MODEL_DIR / relative_path).resolve(strict=True)
            path.relative_to(G2PW_MODEL_DIR.resolve())
            if not path.is_file() or _sha256_file(path) != expected_digest:
                return False
        except (OSError, ValueError):
            return False
    return all(
        (G2PW_MODEL_DIR / required).is_file()
        for required in ("g2pw.onnx", "config.py")
    )


def _extract_g2pw_archive(archive_path: Path, destination: Path) -> dict[str, str]:
    """仅解压普通文件和目录，并拒绝归档路径穿越与特殊文件。

    Extract only regular files and directories, rejecting traversal paths and special
    archive members.
    """
    max_members = 10_000
    max_uncompressed_size = 1_000_000_000
    total_size = 0
    file_hashes = {}
    destination.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive_path, mode="r:gz") as archive:
        for member_index, member in enumerate(archive):
            if member_index >= max_members:
                raise ValueError("G2PW archive contains too many entries")
            member_parts = member.name.split("/")
            if member.isdir() and member_parts[-1] == "":
                member_parts.pop()
            if (
                member.name.startswith("/")
                or "\\" in member.name
                or any(part in {"", ".."} for part in member_parts)
            ):
                raise ValueError(f"Unsafe path in G2PW archive: {member.name!r}")
            member_parts = [part for part in member_parts if part != "."]
            if not member_parts:
                if member.isdir():
                    continue
                raise ValueError(f"Unsafe path in G2PW archive: {member.name!r}")
            member_path = Path(*member_parts)
            output_path = destination / member_path
            if member.isdir():
                output_path.mkdir(parents=True, exist_ok=True)
                output_path.chmod(0o755)
                continue
            if not member.isfile():
                raise ValueError(f"Unsupported G2PW archive entry: {member.name!r}")
            total_size += member.size
            if member.size < 0 or total_size > max_uncompressed_size:
                raise ValueError("G2PW archive exceeds the extraction size limit")
            output_path.parent.mkdir(parents=True, exist_ok=True)
            source = archive.extractfile(member)
            if source is None:
                raise ValueError(f"Could not read G2PW archive entry {member.name!r}")
            digest = hashlib.sha256()
            remaining = member.size
            with source, output_path.open("xb") as output:
                while remaining:
                    block = source.read(min(1024 * 1024, remaining))
                    if not block:
                        raise ValueError(
                            f"Truncated G2PW archive entry {member.name!r}"
                        )
                    output.write(block)
                    digest.update(block)
                    remaining -= len(block)
            output_path.chmod(0o644)
            file_hashes[member_path.as_posix()] = digest.hexdigest()
    if not all((destination / name).is_file() for name in ("g2pw.onnx", "config.py")):
        raise ValueError("G2PW archive is missing its ONNX model or config.py")
    return file_hashes


def _ensure_g2pw_cache() -> None:
    """下载固定 Hugging Face revision 的 G2PW 数据并校验后原子发布到稳定缓存。

    Download G2PW from an immutable Hugging Face revision, verify its SHA-256, and
    atomically publish it into a cache that survives runtime reinstalls.
    """
    PIPER_DATA_DIR.mkdir(parents=True, exist_ok=True)
    with _exclusive_file_lock(G2PW_LOCK):
        if _verify_g2pw_cache():
            return

        with tempfile.TemporaryDirectory(
            prefix=".g2pw-stage-", dir=PIPER_DATA_DIR
        ) as temporary_directory:
            staging_root = Path(temporary_directory)
            archive_path = staging_root / "g2pw.tar.gz"
            request = Request(
                G2PW_ARCHIVE_URL,
                headers={"User-Agent": "Reachy-Mini-Selftest/1.0"},
            )
            digest = hashlib.sha256()
            received = 0
            with (
                urlopen(request, timeout=120) as response,
                archive_path.open("wb") as output,
            ):
                content_length = response.headers.get("Content-Length")
                if content_length and int(content_length) != G2PW_ARCHIVE_SIZE:
                    raise ValueError("G2PW archive Content-Length did not match the pin")
                while True:
                    block = response.read(1024 * 1024)
                    if not block:
                        break
                    received += len(block)
                    if received > G2PW_ARCHIVE_SIZE:
                        raise ValueError("G2PW archive exceeded its pinned size")
                    digest.update(block)
                    output.write(block)
            if received != G2PW_ARCHIVE_SIZE:
                raise ValueError("G2PW archive size did not match the pin")
            if digest.hexdigest() != G2PW_ARCHIVE_SHA256:
                raise ValueError("G2PW archive SHA-256 verification failed")

            extracted_dir = staging_root / "g2pW"
            file_hashes = _extract_g2pw_archive(archive_path, extracted_dir)
            manifest = {
                "revision": G2PW_REVISION,
                "archive_sha256": G2PW_ARCHIVE_SHA256,
                "files": file_hashes,
            }
            (extracted_dir / ".selftest-integrity.json").write_text(
                json.dumps(manifest, indent=2, sort_keys=True) + "\n",
                encoding="utf-8",
            )

            backup_dir = PIPER_DATA_DIR / ".g2pw-backup"
            if backup_dir.exists():
                shutil.rmtree(backup_dir)
            try:
                if G2PW_MODEL_DIR.exists():
                    os.replace(G2PW_MODEL_DIR, backup_dir)
                os.replace(extracted_dir, G2PW_MODEL_DIR)
            except BaseException:
                if backup_dir.exists() and not G2PW_MODEL_DIR.exists():
                    os.replace(backup_dir, G2PW_MODEL_DIR)
                raise
            if backup_dir.exists():
                shutil.rmtree(backup_dir)


def _normalise_key(value: str) -> str:
    """移除名称中的标点和空格差异，以便稳定匹配声音名称。

    Remove punctuation and spacing differences so voice names can be matched
    consistently.
    """
    return re.sub(r"[^a-z0-9]+", "", value.casefold())


def _normalise_language(value: str) -> str:
    """将语言标签规范化为模型目录采用的下划线格式。

    Normalize language tags to the underscore format used by the model directories.
    """
    return re.sub(r"[^a-z0-9]+", "_", value.casefold()).strip("_")


def _read_metadata(model_path: Path) -> dict:
    """读取模型旁的可选元数据；文件缺失或损坏时返回空对象。

    Read optional metadata beside a model and return an empty object if it is missing
    or invalid.
    """
    metadata_path = model_path.parent / "voice-model.json"
    try:
        with metadata_path.open(encoding="utf-8") as metadata_file:
            metadata = json.load(metadata_file)
        return metadata if isinstance(metadata, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _available_voices(language: str) -> list[dict]:
    """列出指定语言下同时具有 ONNX 文件和 Piper JSON 配置的声音。

    List voices for one language that have both an ONNX model and its Piper JSON
    configuration.
    """
    with _shared_file_lock(VOICE_MODEL_LOCK):
        return _available_voices_unlocked(language)


def _available_voices_unlocked(language: str) -> list[dict]:
    """在已持有模型读取锁时扫描完整且已发布的声音目录。

    Scan complete published voice directories while holding the shared model lock.
    """
    language_key = _normalise_language(language)
    language_dir = MODELS_DIR / language_key
    voices = []
    if not language_dir.is_dir():
        return voices

    for model_path in sorted(language_dir.rglob("*.onnx")):
        if any(part.startswith(".") for part in model_path.relative_to(language_dir).parts):
            continue
        config_path = Path(f"{model_path}.json")
        if not config_path.is_file():
            continue
        metadata = _read_metadata(model_path)
        voice_dir = model_path.parent.parent
        voice_name = str(metadata.get("name") or voice_dir.name.replace("_", " ").title())
        voices.append(
            {
                "language": language_key,
                "name": voice_name,
                "model": str(model_path.relative_to(SELFTEST_DIR)),
                "model_path": model_path,
                "config_path": config_path,
                "metadata": metadata,
            }
        )
    return voices


def _select_named_voice(language: str, requested_name: str) -> dict:
    """按显示名或目录名选择声音，并在没有匹配项时给出可用列表。

    Select a voice by display name or directory name and show the installed choices
    when no match exists.
    """
    voices = _available_voices(language)
    if not voices:
        raise FileNotFoundError(
            f"No Piper ONNX voice installed for {language}. "
            "Run ./voice_model.sh -defaults or ./voice_model.sh -add <Hugging Face voice URL>."
        )
    requested_key = _normalise_key(str(requested_name))
    for voice in voices:
        if _normalise_key(voice["name"]) == requested_key:
            return voice
        if _normalise_key(voice["model_path"].parent.parent.name) == requested_key:
            return voice
    available = ", ".join(voice["name"] for voice in voices)
    raise ValueError(
        f"Voice {requested_name!r} is not installed for {language}; available voices: {available}"
    )


def load_speech_plan() -> dict:
    """读取 `.env` 或示例配置，校验每种语言并解析对应的声音模型。

    Read `.env` when present or the example configuration otherwise, validate each
    language entry, and resolve its configured voice model.
    """
    config_path = VOICE_CONFIG if VOICE_CONFIG.is_file() else VOICE_CONFIG_EXAMPLE
    try:
        with config_path.open(encoding="utf-8") as config_file:
            preferences = json.load(config_file)
    except FileNotFoundError as exc:
        raise FileNotFoundError(f"Voice configuration is missing: {config_path}") from exc
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"Invalid JSON in {config_path}: {exc}") from exc
    if not isinstance(preferences, dict) or not preferences:
        raise ValueError(f"{config_path} must contain a non-empty JSON object")

    speeches = []
    for language, settings in preferences.items():
        if not isinstance(language, str) or not isinstance(settings, dict):
            raise ValueError(
                f"Each language in {config_path} must map to an object with default and "
                "greeting fields"
            )
        requested_name = settings.get("default")
        greeting = settings.get("greeting")
        if not isinstance(requested_name, str) or not requested_name.strip():
            raise ValueError(f"{language} in {config_path} needs a non-empty default voice name")
        if not isinstance(greeting, str) or not greeting.strip():
            raise ValueError(f"{language} in {config_path} needs a non-empty greeting")
        voice = _select_named_voice(language, requested_name.strip())
        speeches.append(
            {
                "language": voice["language"],
                "voice": voice,
                "text": greeting.strip(),
            }
        )

    return {
        "config_path": str(config_path),
        "uses_local_config": config_path == VOICE_CONFIG,
        "speeches": speeches,
    }


def synthesize_speech(text: str, voice: dict, output_path: Path) -> None:
    """检查本地 runtime 后调用 Piper ONNX CLI，并在限定时间内生成 WAV。

    Check the local runtime, invoke the Piper ONNX CLI, and produce a WAV file within
    a bounded time.
    """
    with _shared_file_lock(VOICE_MODEL_LOCK), _shared_file_lock(RUNTIME_LOCK):
        _synthesize_speech_locked(text, voice, output_path)


def _synthesize_speech_locked(text: str, voice: dict, output_path: Path) -> None:
    """在模型和 runtime 共享锁内运行 Piper，避免安装期间资源路径切换。

    Run Piper while holding shared model and runtime locks so installation cannot
    switch or remove resources during synthesis; Chinese voices use the pinned G2PW
    cache instead of Piper's mutable first-use download.
    """
    runtime_dir = _active_runtime_dir()
    language = str(voice.get("language", "")).casefold()
    uses_g2pw = language == "zh" or language.startswith("zh_")
    piper_python = runtime_dir / "piper-venv" / "bin" / "python"
    ffmpeg_binary = runtime_dir / "bin" / "ffmpeg"
    if not piper_python.is_file() or not piper_python.stat().st_mode & 0o111:
        raise FileNotFoundError(
            f"Piper runtime is missing at {piper_python}; run ./set_local_env.sh -install."
        )
    if not ffmpeg_binary.is_file() or not ffmpeg_binary.stat().st_mode & 0o111:
        raise FileNotFoundError(
            f"FFmpeg runtime is missing at {ffmpeg_binary}; run ./set_local_env.sh -install."
        )
    output_path.parent.mkdir(parents=True, exist_ok=True)
    command = [
        str(piper_python),
        "-m",
        "piper",
        "--model",
        str(voice["model_path"]),
        "--config",
        str(voice["config_path"]),
        "--output_file",
        str(output_path),
    ]
    PIPER_DATA_DIR.mkdir(parents=True, exist_ok=True)
    if uses_g2pw:
        _ensure_g2pw_cache()
    try:
        # Piper downloads public phonemizer assets from Hugging Face. An expired
        # cached account token can otherwise turn those public GETs into 401s.
        piper_environment = os.environ.copy()
        piper_environment["HF_HUB_DISABLE_IMPLICIT_TOKEN"] = "1"
        with (
            _shared_file_lock(G2PW_LOCK)
            if uses_g2pw
            else nullcontext()
        ):
            subprocess.run(
                command,
                input=text,
                text=True,
                check=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=90,
                env=piper_environment,
                cwd=PIPER_DATA_DIR,
            )
    except subprocess.CalledProcessError as exc:
        details = exc.stderr.strip() or exc.stdout.strip() or str(exc)
        raise RuntimeError(f"Piper synthesis failed: {details}") from exc
    except subprocess.TimeoutExpired as exc:
        raise TimeoutError("Piper synthesis exceeded 90 seconds") from exc
    if not output_path.is_file() or output_path.stat().st_size <= 44:
        raise RuntimeError("Piper did not produce a valid WAV file")


def play_wav(wav_path: Path, mini: object) -> None:
    """用 FFmpeg 将 WAV 转为扬声器采样率的 PCM，并分帧送入 Reachy。

    Convert the WAV to speaker-rate PCM with FFmpeg and stream the samples to Reachy
    in bounded frames.
    """
    output_rate = int(mini.media.get_output_audio_samplerate())
    if output_rate <= 0:
        raise RuntimeError(f"Invalid Reachy speaker sample rate: {output_rate}")

    with _shared_file_lock(RUNTIME_LOCK):
        ffmpeg_binary = _active_runtime_dir() / "bin" / "ffmpeg"
        if not ffmpeg_binary.is_file() or not ffmpeg_binary.stat().st_mode & 0o111:
            raise FileNotFoundError(
                f"FFmpeg runtime is missing at {ffmpeg_binary}; "
                "run ./set_local_env.sh -install."
            )
        command = [
            str(ffmpeg_binary),
            "-nostdin",
            "-v",
            "error",
            "-i",
            str(wav_path),
            "-ac",
            "1",
            "-ar",
            str(output_rate),
            "-f",
            "f32le",
            "-acodec",
            "pcm_f32le",
            "pipe:1",
        ]
        try:
            converted = subprocess.run(
                command,
                check=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=30,
            )
        except subprocess.CalledProcessError as exc:
            details = exc.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"FFmpeg audio conversion failed: {details or exc}") from exc
        except subprocess.TimeoutExpired as exc:
            raise TimeoutError("FFmpeg audio conversion exceeded 30 seconds") from exc

    samples = np.frombuffer(converted.stdout, dtype="<f4")
    if samples.size == 0:
        raise RuntimeError("FFmpeg returned no audio samples")

    chunk_size = max(1, output_rate // 5)
    playback_started = False
    try:
        mini.media.start_playing()
        playback_started = True
        for start in range(0, samples.size, chunk_size):
            frame = samples[start : start + chunk_size]
            mini.media.push_audio_sample(frame)
            time.sleep(frame.size / output_rate)
    finally:
        if playback_started:
            mini.media.stop_playing()


def create_temporary_wav(text: str, voice: dict) -> tuple[tempfile.TemporaryDirectory, Path]:
    """在私有临时目录中合成 WAV，并同时返回文件路径和清理句柄。

    Synthesize a WAV in a private temporary directory and return both its path and the
    cleanup handle.
    """
    tempdir = tempfile.TemporaryDirectory(prefix="reachy-selftest-piper-")
    wav_path = Path(tempdir.name) / "welcome.wav"
    try:
        synthesize_speech(text, voice, wav_path)
    except Exception:
        tempdir.cleanup()
        raise
    return tempdir, wav_path
