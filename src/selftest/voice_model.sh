#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
MODELS_DIR="$SCRIPT_DIR/models"
PYTHON="python3"
if [[ -x /venvs/apps_venv/bin/python ]]; then
    PYTHON=/venvs/apps_venv/bin/python
fi

usage() {
    cat <<'EOF'
Usage:
  ./voice_model.sh -defaults
  ./voice_model.sh -add <Hugging Face model or folder URL>
  ./voice_model.sh -list

-defaults downloads every voice selected by src/selftest/.env.example from
the official rhasspy/piper-voices model index.
For Piper voices, pass the model .onnx file URL or its Hugging Face folder URL.
The ONNX model, matching .onnx.json config, and source metadata are downloaded
under models/<language>/<voice>/<quality>/.
EOF
}

case "${1:-}" in
    -defaults|--defaults)
        if [[ $# -ne 1 ]]; then
            usage >&2
            exit 2
        fi
        model_urls="$("$PYTHON" - "$SCRIPT_DIR/.env.example" <<'PY'
"""从示例配置和固定版本的官方索引解析默认声音下载链接。

Resolve default voice download links from the example config and a pinned official
voice-index revision.
"""

import json
import re
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from pathlib import Path

config_path = Path(sys.argv[1])
try:
    config = json.loads(config_path.read_text(encoding="utf-8"))
except (OSError, json.JSONDecodeError) as exc:
    raise SystemExit(f"Could not read {config_path}: {exc}") from exc
if not isinstance(config, dict) or not config:
    raise SystemExit(f"{config_path} must contain a non-empty JSON object")

def normalise(value):
    """消除大小写、标点和空格差异，以便比较语言与声音名称。

    Remove case, punctuation, and spacing differences when matching language and
    voice names.
    """
    return re.sub(r"[^a-z0-9]+", "", str(value).casefold())

try:
    ref_request = Request(
        "https://huggingface.co/api/models/rhasspy/piper-voices/revision/main",
        headers={"User-Agent": "Reachy-Mini-Selftest/1.0"},
    )
    with urlopen(ref_request, timeout=60) as response:
        repository_info = json.load(response)
    if not isinstance(repository_info, dict):
        raise ValueError("The Hugging Face API returned an invalid repository response")
    repository_revision = repository_info.get("sha")
    if not isinstance(repository_revision, str) or not re.fullmatch(r"[0-9a-f]{40,64}", repository_revision):
        raise ValueError("The Hugging Face API returned no immutable repository revision")
    request = Request(
        f"https://huggingface.co/rhasspy/piper-voices/resolve/{repository_revision}/voices.json",
        headers={"User-Agent": "Reachy-Mini-Selftest/1.0"},
    )
    with urlopen(request, timeout=60) as response:
        index_bytes = response.read(64 * 1024 * 1024 + 1)
    if len(index_bytes) > 64 * 1024 * 1024:
        raise ValueError("The Piper voice index exceeds the size limit")
    voice_index = json.loads(index_bytes)
    if not isinstance(voice_index, dict):
        raise ValueError("The Hugging Face voice index is not a JSON object")
except (HTTPError, URLError, json.JSONDecodeError, OSError, ValueError) as exc:
    raise SystemExit(f"Could not read the official Piper voice index: {exc}") from exc

urls = []
for language, settings in config.items():
    if not isinstance(language, str) or not isinstance(settings, dict):
        raise SystemExit(f"Invalid language entry in {config_path}: {language!r}")
    voice_name = settings.get("default")
    if not isinstance(voice_name, str) or not voice_name.strip():
        raise SystemExit(f"{language} needs a non-empty default voice name")
    candidates = []
    for item in voice_index.values():
        if not isinstance(item, dict):
            continue
        item_language = (item.get("language") or {}).get("code", "")
        if normalise(item_language) != normalise(language):
            continue
        if normalise(item.get("name", "")) != normalise(voice_name):
            continue
        files = item.get("files") or {}
        model_paths = [path for path in files if path.lower().endswith(".onnx")]
        if len(model_paths) != 1:
            continue
        quality = str(item.get("quality", "")).casefold()
        quality_order = {"medium": 0, "low": 1, "x_low": 2, "high": 3}
        candidates.append((quality_order.get(quality, 4), quality, model_paths[0]))
    if not candidates:
        raise SystemExit(
            f"Could not find Piper voice {voice_name!r} for {language} in the official voice index"
        )
    _, quality, model_path = min(candidates)
    folder = model_path.rsplit("/", 1)[0]
    urls.append(
        f"https://huggingface.co/rhasspy/piper-voices/tree/{repository_revision}/{folder}"
    )

for url in dict.fromkeys(urls):
    print(url)
PY
        )"
        while IFS= read -r model_url; do
            [[ -n "$model_url" ]] || continue
            printf 'Downloading configured Piper voice: %s\n' "$model_url"
            bash "$SCRIPT_DIR/voice_model.sh" -add "$model_url"
        done <<< "$model_urls"
        ;;
    -list|--list)
        "$PYTHON" - "$MODELS_DIR" <<'PY'
"""列出本地具有对应 Piper 配置文件的 ONNX 声音模型。

List local ONNX voice models that have their corresponding Piper config files.
"""

import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
models = sorted(root.rglob("*.onnx")) if root.is_dir() else []
models = [model for model in models if not any(part.startswith(".") for part in model.relative_to(root).parts)]
if not models:
    print("No Piper voice models installed.")
    raise SystemExit(0)

for model in models:
    if not Path(f"{model}.json").is_file():
        continue
    metadata_path = model.parent / "voice-model.json"
    try:
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        metadata = {}
    language = metadata.get("language", model.relative_to(root).parts[0])
    name = metadata.get("name", model.parent.parent.name.replace("_", " ").title())
    quality = metadata.get("quality", model.parent.name)
    print(f"{language}\t{name}\t{quality}\t{model.relative_to(root)}")
PY
        ;;
    -add|--add)
        if [[ $# -ne 2 ]]; then
            usage >&2
            exit 2
        fi
        mkdir -p "$MODELS_DIR"
        "$PYTHON" - "$MODELS_DIR" "$2" <<'PY'
"""安全下载 Hugging Face Piper 模型并在校验后整体发布。

Safely download a Hugging Face Piper model and publish it only after verification.
"""

import hashlib
import fcntl
import json
import os
import re
import shutil
import signal
import sys
import tempfile
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, unquote, urlparse
from urllib.request import Request, urlopen

models_root = Path(sys.argv[1]).resolve()
source_url = sys.argv[2]

def abort_safely(signum, _frame):
    """在发布期间收到终止信号时抛出可回滚异常。

    Raise a rollback-friendly exception when a termination signal arrives during
    publication.
    """
    raise KeyboardInterrupt(f"Received signal {signum} during voice installation")

for handled_signal in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    signal.signal(handled_signal, abort_safely)

parsed = urlparse(source_url)
if parsed.scheme != "https" or parsed.netloc.casefold() not in {
    "huggingface.co",
    "www.huggingface.co",
} or parsed.query or parsed.fragment:
    raise SystemExit("Only https://huggingface.co model URLs are accepted.")

parts = [unquote(part) for part in parsed.path.strip("/").split("/") if part]
if len(parts) < 4 or parts[2] not in {"tree", "resolve", "blob"}:
    raise SystemExit("Expected a Hugging Face model URL with a revision and model path.")
repo = "/".join(parts[:2])
revision = parts[3]
model_path = "/".join(parts[4:])
if not model_path:
    raise SystemExit("The URL must point to a voice folder or an .onnx file.")
if any(part in {"", ".", ".."} for part in parts[:2] + parts[3:]):
    raise SystemExit("The URL contains an invalid repository, revision, or model path.")
if not all(re.fullmatch(r"[A-Za-z0-9._-]+", part) for part in parts[:2] + [revision]):
    raise SystemExit("The repository and revision may contain only letters, digits, '.', '_' or '-'.")

MAX_JSON_BYTES = 32 * 1024 * 1024
MAX_MODEL_BYTES = 1_000_000_000
MAX_CONFIG_BYTES = 8 * 1024 * 1024

def request_bytes(url, limit=MAX_JSON_BYTES):
    """读取具备响应大小和连接时间上限的 HTTPS 内容。

    Read HTTPS content with response-size and connection-time limits.
    """
    request = Request(url, headers={"User-Agent": "Reachy-Mini-Selftest/1.0"})
    with urlopen(request, timeout=60) as response:
        content_length = response.headers.get("Content-Length")
        if content_length and int(content_length) > limit:
            raise ValueError(f"Remote response exceeds the {limit}-byte limit")
        payload = response.read(limit + 1)
    if len(payload) > limit:
        raise ValueError(f"Remote response exceeds the {limit}-byte limit")
    return payload

def encoded_path(path):
    """编码仓库路径的各个片段，同时保留斜线分隔符。

    Encode each repository-path segment while preserving slash separators.
    """
    return "/".join(quote(piece, safe="") for piece in path.split("/"))

def safe_repo_path(path):
    """拒绝 Hugging Face 返回的绝对路径和目录穿越路径。

    Reject absolute paths and traversal paths returned by Hugging Face.
    """
    parts = path.split("/")
    if not path or path.startswith("/") or any(part in {"", ".", ".."} for part in parts):
        raise ValueError(f"Invalid path returned by Hugging Face: {path!r}")
    return path

try:
    revision_url = (
        f"https://huggingface.co/api/models/{quote(repo, safe='/')}"
        f"/revision/{quote(revision, safe='')}"
    )
    revision_info = json.loads(request_bytes(revision_url, limit=2 * 1024 * 1024))
    resolved_revision = revision_info.get("sha") if isinstance(revision_info, dict) else None
    if not isinstance(resolved_revision, str) or not re.fullmatch(r"[0-9a-f]{40,64}", resolved_revision):
        raise ValueError("Hugging Face did not return an immutable commit revision")
except (HTTPError, URLError, json.JSONDecodeError, OSError, ValueError) as exc:
    raise SystemExit(f"Could not resolve the Hugging Face revision: {exc}") from exc

api_base = f"https://huggingface.co/api/models/{quote(repo, safe='/')}"
resolve_base = (
    f"https://huggingface.co/{quote(repo, safe='/')}"
    f"/resolve/{quote(resolved_revision, safe='')}/"
)

def list_tree(path):
    """分页读取指定 revision 的文件树并校验每个仓库路径。

    Read the file tree for a resolved revision and validate every repository path.
    """
    suffix = f"/{encoded_path(path)}" if path else ""
    tree_url = f"{api_base}/tree/{quote(resolved_revision, safe='')}{suffix}?expand=true"
    try:
        entries = json.loads(request_bytes(tree_url))
    except (HTTPError, URLError, json.JSONDecodeError, OSError, ValueError) as exc:
        raise SystemExit(f"Could not list Hugging Face folder {path!r}: {exc}") from exc
    if not isinstance(entries, list):
        raise SystemExit(f"Hugging Face returned an invalid file listing for {path!r}")
    result = {}
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("path"), str):
            continue
        item_path = entry["path"]
        if path and not item_path.startswith(path + "/") and item_path != path:
            item_path = f"{path.rstrip('/')}/{item_path}"
        try:
            result[safe_repo_path(item_path)] = entry
        except ValueError as exc:
            raise SystemExit(str(exc)) from exc
    return result

is_model_file = model_path.casefold().endswith(".onnx")
if is_model_file:
    model_path = safe_repo_path(model_path)
    parent = str(Path(model_path).parent)
    if parent == ".":
        parent = ""
    tree_entries = list_tree(parent)
    if model_path not in tree_entries:
        raise SystemExit(f"The linked ONNX file was not found in the resolved revision: {model_path}")
else:
    folder_path = safe_repo_path(model_path.rstrip("/"))
    tree_entries = list_tree(folder_path)
    candidates = [
        (path, entry)
        for path, entry in tree_entries.items()
        if path.casefold().endswith(".onnx") and entry.get("type") in {None, "file"}
    ]
    if len(candidates) != 1:
        raise SystemExit(
            f"Expected exactly one .onnx model in the linked folder; found {len(candidates)}. "
            "Link directly to the model file."
        )
    model_path, _ = candidates[0]

config_path = f"{model_path}.json"
model_entry = tree_entries.get(model_path)
config_entry = tree_entries.get(config_path)
if not isinstance(model_entry, dict) or not isinstance(config_entry, dict):
    raise SystemExit("The resolved folder must contain the ONNX model and its matching JSON config.")

def expected_size(entry, limit, label):
    """从 Hugging Face 元数据读取文件大小并应用指定上限。

    Read the file size from Hugging Face metadata and enforce the requested limit.
    """
    lfs = entry.get("lfs") or {}
    size = lfs.get("size") if isinstance(lfs, dict) else None
    if not isinstance(size, int):
        size = entry.get("size")
    if not isinstance(size, int) or size <= 0 or size > limit:
        raise ValueError(f"{label} has an invalid or excessive remote size: {size!r}")
    return size

def verify_payload(payload, entry, label, limit):
    """核验已有响应体的大小和 Hugging Face 内容摘要。

    Verify the size and Hugging Face content digest of an in-memory response body.
    """
    size = expected_size(entry, limit, label)
    if len(payload) != size:
        raise ValueError(f"{label} size mismatch: expected {size}, received {len(payload)}")
    lfs = entry.get("lfs") or {}
    lfs_digest = (
        (lfs.get("sha256") or lfs.get("oid")) if isinstance(lfs, dict) else None
    )
    oid = lfs_digest or entry.get("oid")
    if isinstance(oid, str) and (oid.startswith("sha256:") or re.fullmatch(r"[0-9a-f]{64}", oid)):
        actual = hashlib.sha256(payload).hexdigest()
        expected = oid.partition(":")[2] if ":" in oid else oid
    elif isinstance(oid, str) and re.fullmatch(r"[0-9a-f]{40}", oid):
        actual = hashlib.sha1(b"blob " + str(len(payload)).encode() + b"\0" + payload).hexdigest()
        expected = oid
    else:
        raise ValueError(f"{label} has no supported Hugging Face content digest")
    if actual != expected:
        raise ValueError(f"{label} digest verification failed")
    return size

def download_verified(url, output_path, entry, label):
    """流式下载模型或配置，并在 staging 文件上核验大小和摘要。

    Stream a model or config to a staging file and verify its size and digest.
    """
    size = expected_size(entry, MAX_MODEL_BYTES, label)
    lfs = entry.get("lfs") or {}
    lfs_digest = (
        (lfs.get("sha256") or lfs.get("oid")) if isinstance(lfs, dict) else None
    )
    oid = lfs_digest or entry.get("oid")
    sha256 = hashlib.sha256()
    git_sha1 = hashlib.sha1(b"blob " + str(size).encode() + b"\0")
    total = 0
    request = Request(url, headers={"User-Agent": "Reachy-Mini-Selftest/1.0"})
    with urlopen(request, timeout=120) as response:
        content_length = response.headers.get("Content-Length")
        if content_length and int(content_length) != size:
            raise ValueError(f"{label} Content-Length does not match the repository metadata")
        with output_path.open("wb") as output:
            while True:
                block = response.read(1024 * 1024)
                if not block:
                    break
                total += len(block)
                if total > MAX_MODEL_BYTES:
                    raise ValueError(f"{label} exceeded the maximum allowed size")
                output.write(block)
                sha256.update(block)
                git_sha1.update(block)
    if total != size:
        raise ValueError(f"{label} size mismatch: expected {size}, received {total}")
    if isinstance(oid, str) and (oid.startswith("sha256:") or re.fullmatch(r"[0-9a-f]{64}", oid)):
        expected = oid.partition(":")[2] if ":" in oid else oid
        actual = sha256.hexdigest()
    elif isinstance(oid, str) and re.fullmatch(r"[0-9a-f]{40}", oid):
        expected = oid
        actual = git_sha1.hexdigest()
    else:
        raise ValueError(f"{label} has no supported Hugging Face content digest")
    if actual != expected:
        raise ValueError(f"{label} digest verification failed")
    return size

try:
    config_bytes = request_bytes(resolve_base + encoded_path(config_path), MAX_CONFIG_BYTES)
    verify_payload(config_bytes, config_entry, "Piper model config", MAX_CONFIG_BYTES)
    model_config = json.loads(config_bytes)
    if not isinstance(model_config, dict):
        raise ValueError("Piper model config must be a JSON object")
except (HTTPError, URLError, json.JSONDecodeError, OSError, ValueError) as exc:
    raise SystemExit(f"Could not download the Piper model config {config_path}: {exc}") from exc

language = str((model_config.get("language") or {}).get("code") or "")
if not language:
    filename = Path(model_path).name
    match = re.match(r"([a-z]{2,3}_[A-Za-z]{2,4})-", filename)
    if match:
        language = match.group(1)
if not language:
    path_parts = model_path.split("/")
    language = next((part for part in path_parts if re.fullmatch(r"[a-z]{2,3}_[A-Za-z]{2,4}", part)), "")
if not language:
    raise SystemExit("Could not determine the voice language from its Piper config/path.")
language_key = re.sub(r"[^a-z0-9]+", "_", language.casefold()).strip("_")
if not language_key:
    raise SystemExit("Could not derive a safe language directory from the Piper config.")

path_parts = model_path.split("/")
voice_slug = ""
quality = "default"
for index, part in enumerate(path_parts):
    if part.casefold() == language.casefold() and index + 1 < len(path_parts):
        voice_slug = path_parts[index + 1]
        if index + 2 < len(path_parts):
            quality = path_parts[index + 2]
        break
if not voice_slug:
    stem = Path(model_path).name.removesuffix(".onnx")
    tokens = stem.split("-")
    if tokens and tokens[0].casefold() == language.casefold():
        voice_slug = "_".join(tokens[1:-1]) or tokens[-1]
        quality = tokens[-1] if len(tokens) > 2 else "default"
    else:
        voice_slug = Path(model_path).parent.name or stem
voice_key = re.sub(r"[^a-z0-9]+", "_", voice_slug.casefold()).strip("_")
quality_key = re.sub(r"[^a-z0-9]+", "_", quality.casefold()).strip("_") or "default"
if not voice_key:
    raise SystemExit("Could not derive a safe voice directory from the model path.")
display_name = re.sub(r"[_-]+", " ", voice_slug).strip().title()
target_dir = models_root / language_key / voice_key / quality_key
target_dir.parent.mkdir(parents=True, exist_ok=True)

with tempfile.TemporaryDirectory(prefix=".voice-download-", dir=models_root.parent) as tempdir:
    staging = Path(tempdir)
    model_file = staging / "model.onnx"
    try:
        download_verified(
            resolve_base + encoded_path(model_path), model_file, model_entry, "Piper ONNX model"
        )
    except (HTTPError, URLError, OSError, ValueError) as exc:
        raise SystemExit(f"Could not download the Piper ONNX model: {exc}") from exc
    config_output = staging / "model.onnx.json"
    config_output.write_text(
        json.dumps(model_config, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    metadata = {
        "language": language_key,
        "name": display_name,
        "quality": quality_key,
        "repository": repo,
        "revision": resolved_revision,
        "model_path": model_path,
        "model_url": source_url,
    }
    (staging / "voice-model.json").write_text(
        json.dumps(metadata, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    lock_path = models_root.parent / ".voice-model-install.lock"
    with lock_path.open("a", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        backup_dir = Path(
            tempfile.mkdtemp(prefix=".voice-backup-", dir=models_root.parent)
        )
        backup_dir.rmdir()
        try:
            if target_dir.exists():
                os.replace(target_dir, backup_dir)
            os.replace(staging, target_dir)
        except BaseException:
            if backup_dir.exists() and not target_dir.exists():
                os.replace(backup_dir, target_dir)
            raise
        if backup_dir.exists():
            shutil.rmtree(backup_dir)

print(f"Installed: {language_key} / {display_name} ({quality_key}) @ {resolved_revision[:12]}")
print(f"Directory: {target_dir}")
PY
        ;;
    -h|--help|help)
        usage
        ;;
    *)
        usage >&2
        exit 2
        ;;
esac
