#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
RUNTIME_DIR="$SCRIPT_DIR/runtime"
ACTIVE_RUNTIME_DIR="$RUNTIME_DIR/current"
PIPER_VERSION="1.8.0"
PIPER_PACKAGE="piper-tts[zh,ja]==${PIPER_VERSION}"
FFMPEG_RELEASE_TAG="autobuild-2026-12-02-15-56"
FFMPEG_ARCHIVE_NAME="ffmpeg-N-129461-ga2c031c450-linuxarm64-gpl.tar.xz"
FFMPEG_SHA256="0ec96c1a3e8d09f12d3728ae49b1a7b074b10394bb2376a515b44af51f74991e"
FFMPEG_URL="https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/${FFMPEG_RELEASE_TAG}/${FFMPEG_ARCHIVE_NAME}"
_INSTALL_STAGING=""
_INSTALL_VERSION_DIR=""
_INSTALL_LINK=""
RUNTIME_LOCK_HELD=0
RUNTIME_USE_LOCK_HELD=0

lock_runtime_changes() {
    if [[ "$RUNTIME_LOCK_HELD" -eq 1 ]]; then
        return
    fi
    command -v flock >/dev/null || { echo 'flock is required' >&2; exit 1; }
    exec {RUNTIME_LOCK_FD}>"$SCRIPT_DIR/.runtime-install.lock"
    flock -x "$RUNTIME_LOCK_FD"
    RUNTIME_LOCK_HELD=1
}

lock_runtime_use() {
    local mode="$1"
    command -v flock >/dev/null || { echo 'flock is required' >&2; exit 1; }
    exec {RUNTIME_USE_LOCK_FD}>"$SCRIPT_DIR/.runtime-activation.lock"
    flock "$mode" "$RUNTIME_USE_LOCK_FD"
    RUNTIME_USE_LOCK_HELD=1
}

unlock_runtime_use() {
    if [[ "$RUNTIME_USE_LOCK_HELD" -eq 1 ]]; then
        flock -u "$RUNTIME_USE_LOCK_FD"
        exec {RUNTIME_USE_LOCK_FD}>&-
        RUNTIME_USE_LOCK_HELD=0
    fi
}

cleanup_install() {
    unlock_runtime_use
    if [[ -n "$_INSTALL_VERSION_DIR" && -d "$_INSTALL_VERSION_DIR" ]]; then
        local active_target=""
        if [[ -L "$ACTIVE_RUNTIME_DIR" ]]; then
            active_target="$(readlink -- "$ACTIVE_RUNTIME_DIR")"
        fi
        if [[ "$active_target" != "versions/${_INSTALL_VERSION_DIR##*/}" ]]; then
            rm -rf -- "$_INSTALL_VERSION_DIR"
        fi
    fi
    if [[ -n "$_INSTALL_LINK" && -e "$_INSTALL_LINK" ]]; then
        rm -f -- "$_INSTALL_LINK"
    fi
    if [[ -n "$_INSTALL_STAGING" && -e "$_INSTALL_STAGING" ]]; then
        rm -rf -- "$_INSTALL_STAGING"
    fi
}

usage() {
    cat <<'EOF'
Usage:
  ./set_local_env.sh -install  Download the Piper and FFmpeg runtimes locally.
  ./set_local_env.sh -clear    Remove downloaded runtime files.
  ./set_local_env.sh -status   Show installation state and runtime versions.
EOF
}

status() {
    lock_runtime_use -s
    local active_runtime="$RUNTIME_DIR"
    if [[ -d "$ACTIVE_RUNTIME_DIR" ]]; then
        active_runtime="$ACTIVE_RUNTIME_DIR"
    fi
    local piper_python="$active_runtime/piper-venv/bin/python"
    local ffmpeg="$active_runtime/bin/ffmpeg"
    local versions="$active_runtime/runtime-versions.txt"
    local installed=0
    if [[ -x "$piper_python" && -x "$ffmpeg" ]]; then
        installed=1
    fi
    printf 'Runtime directory: %s\n' "$RUNTIME_DIR"
    printf 'Installed: %s\n' "$([[ $installed -eq 1 ]] && echo yes || echo no)"
    if [[ -f "$versions" ]]; then
        cat "$versions"
    fi
    if [[ -x "$piper_python" ]]; then
        printf 'Piper version: %s\n' "$("$piper_python" -c 'import importlib.metadata; print(importlib.metadata.version("piper-tts"))')"
        printf 'Piper Python: %s\n' "$piper_python"
        if "$piper_python" -c 'import pyopenjtalk' >/dev/null 2>&1; then
            printf 'Piper Japanese phonemizer: installed\n'
        else
            printf 'Piper Japanese phonemizer: missing\n'
        fi
    else
        printf 'Piper runtime: missing\n'
    fi
    if [[ -x "$ffmpeg" ]]; then
        printf 'FFmpeg: %s\n' "$("$ffmpeg" -version | head -n 1)"
    else
        printf 'FFmpeg: missing\n'
    fi
    unlock_runtime_use
    [[ $installed -eq 1 ]]
}

install_runtime() {
    local machine staging staging_runtime ffmpeg_archive ffmpeg_path python_base
    local staging_python staging_ffmpeg version_dir version_id activation_link
    lock_runtime_changes
    machine="$(uname -m)"
    case "$machine" in
        aarch64|arm64) ;;
        *)
            printf 'Unsupported architecture: %s (this installer currently targets aarch64)\n' "$machine" >&2
            exit 1
            ;;
    esac
    command -v curl >/dev/null || { echo 'curl is required' >&2; exit 1; }
    command -v tar >/dev/null || { echo 'tar is required' >&2; exit 1; }
    command -v xz >/dev/null || { echo 'xz is required' >&2; exit 1; }
    command -v sha256sum >/dev/null || { echo 'sha256sum is required' >&2; exit 1; }

    staging="$(mktemp -d "$SCRIPT_DIR/.runtime-install.XXXXXX")"
    _INSTALL_STAGING="$staging"
    trap cleanup_install EXIT
    staging_runtime="$staging/runtime"
    staging_python="$staging_runtime/piper-venv/bin/python"
    staging_ffmpeg="$staging_runtime/bin/ffmpeg"
    mkdir -p "$staging_runtime/bin"
    if [[ -f "$RUNTIME_DIR/.gitkeep" ]]; then
        cp -- "$RUNTIME_DIR/.gitkeep" "$staging_runtime/.gitkeep"
    fi
    ffmpeg_archive="$staging/$FFMPEG_ARCHIVE_NAME"

    python_base="${REACHY_APPS_PYTHON:-/venvs/apps_venv/bin/python}"
    if [[ ! -x "$python_base" ]]; then
        python_base="$(command -v python3 || true)"
    fi
    [[ -n "$python_base" && -x "$python_base" ]] || { echo 'Python 3 is required' >&2; exit 1; }
    echo "Installing Piper ${PIPER_VERSION} Python runtime for ${machine}..."
    "$python_base" -m venv "$staging_runtime/piper-venv"
    "$staging_python" -m pip install --no-cache-dir --only-binary=:all: "$PIPER_PACKAGE"
    "$staging_python" -c 'import onnxruntime, piper'

    echo "Downloading pinned FFmpeg arm64 build ${FFMPEG_RELEASE_TAG}..."
    curl --fail --location --retry 3 --retry-delay 2 --max-filesize 100000000 \
        "$FFMPEG_URL" --output "$ffmpeg_archive"
    printf '%s  %s\n' "$FFMPEG_SHA256" "$ffmpeg_archive" | sha256sum --check --status \
        || { echo 'FFmpeg archive SHA-256 verification failed' >&2; exit 1; }
    mkdir -p "$staging/ffmpeg"
    tar -xJf "$ffmpeg_archive" -C "$staging/ffmpeg"
    ffmpeg_path="$(find "$staging/ffmpeg" -type f -name ffmpeg -perm -u+x -print -quit)"
    [[ -n "$ffmpeg_path" ]] || { echo 'FFmpeg executable was not found in the archive' >&2; exit 1; }
    install -m 755 "$ffmpeg_path" "$staging_ffmpeg"
    if [[ -x "$(dirname -- "$ffmpeg_path")/ffprobe" ]]; then
        install -m 755 "$(dirname -- "$ffmpeg_path")/ffprobe" "$staging_runtime/bin/ffprobe"
    fi

    {
        printf 'Piper package: %s\n' "$PIPER_PACKAGE"
        printf 'Piper source: PyPI\n'
        printf 'Python runtime: %s\n' "$("$staging_python" --version)"
        printf 'Pip version: %s\n' "$("$staging_python" -m pip --version)"
        printf 'FFmpeg release: %s\n' "$FFMPEG_RELEASE_TAG"
        printf 'FFmpeg SHA-256: %s\n' "$FFMPEG_SHA256"
        printf 'FFmpeg version: %s\n' "$("$staging_ffmpeg" -version | head -n 1)"
        printf 'FFmpeg source: %s\n' "$FFMPEG_URL"
        printf 'Architecture: %s\n' "$machine"
        printf 'Installed at: %s\n' "$(date -Is)"
    } > "$staging_runtime/runtime-versions.txt"
    "$staging_python" -m pip freeze > "$staging_runtime/pip-freeze.txt"

    mkdir -p "$RUNTIME_DIR/versions"
    version_dir="$(mktemp -d "$RUNTIME_DIR/versions/piper-runtime.XXXXXX")"
    rmdir -- "$version_dir"
    _INSTALL_VERSION_DIR="$version_dir"
    mv -T -- "$staging_runtime" "$version_dir"
    version_id="${version_dir##*/}"
    activation_link="$(mktemp "$RUNTIME_DIR/.current-link.XXXXXX")"
    rm -f -- "$activation_link"
    _INSTALL_LINK="$activation_link"
    ln -s "versions/$version_id" "$activation_link"

    lock_runtime_use -x
    mv -Tf -- "$activation_link" "$ACTIVE_RUNTIME_DIR"
    _INSTALL_LINK=""
    _INSTALL_VERSION_DIR=""
    find "$RUNTIME_DIR" -mindepth 1 -maxdepth 1 \
        ! -name '.gitkeep' ! -name 'current' ! -name 'versions' \
        -exec rm -rf -- {} +
    find "$RUNTIME_DIR/versions" -mindepth 1 -maxdepth 1 \
        ! -name "$version_id" -exec rm -rf -- {} +
    unlock_runtime_use
    echo 'Runtime installation completed.'
    status
}

case "${1:-}" in
    -install|--install)
        install_runtime
        ;;
    -clear|--clear)
        lock_runtime_changes
        lock_runtime_use -x
        rm -rf -- "$ACTIVE_RUNTIME_DIR" "$RUNTIME_DIR/versions"
        mkdir -p "$RUNTIME_DIR"
        find "$RUNTIME_DIR" -mindepth 1 -maxdepth 1 \
            ! -name '.gitkeep' -exec rm -rf -- {} +
        unlock_runtime_use
        echo 'Downloaded Piper and FFmpeg runtimes removed.'
        ;;
    -status|--status)
        status
        ;;
    -h|--help|help)
        usage
        ;;
    *)
        usage >&2
        exit 2
        ;;
esac
