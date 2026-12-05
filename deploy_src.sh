#!/usr/bin/env bash

set -euo pipefail

usage() {
    printf 'Usage: %s user@ip-address\n' "${0##*/}" >&2
    printf 'Example: %s pollen@192.168.1.31\n' "${0##*/}" >&2
}

if [[ $# -ne 1 ]]; then
    usage
    exit 2
fi

target=$1
if [[ ! $target =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9][A-Za-z0-9.-]*$ ]]; then
    printf 'Invalid target %q. Use the format user@ip-address.\n' "$target" >&2
    exit 2
fi

if ! command -v scp >/dev/null 2>&1; then
    printf 'scp is required but was not found in PATH.\n' >&2
    exit 127
fi

if ! command -v git >/dev/null 2>&1; then
    printf 'git is required to apply repository ignore rules.\n' >&2
    exit 127
fi

if ! command -v tar >/dev/null 2>&1; then
    printf 'tar is required to prepare the source directories.\n' >&2
    exit 127
fi

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
shopt -s nullglob
src_directories=("$repo_root"/src/*/)

if [[ ${#src_directories[@]} -eq 0 ]]; then
    printf 'No directories were found under %s/src.\n' "$repo_root" >&2
    exit 1
fi

staging_root=$(mktemp -d "${TMPDIR:-/tmp}/reachy-src-deploy.XXXXXX")
trap 'rm -rf -- "$staging_root"' EXIT

src_pathspecs=()
for directory in "${src_directories[@]}"; do
    directory_name=${directory%/}
    directory_name=${directory_name##*/}
    src_pathspecs+=("src/$directory_name")
done

raw_file_manifest="$staging_root/.source-files"
ignored_file_manifest="$staging_root/.ignored-tracked-files"
file_manifest="$staging_root/.included-files"
if ! git -C "$repo_root" ls-files \
    --cached \
    --others \
    --exclude-standard \
    -z \
    -- \
    "${src_pathspecs[@]}" >"$raw_file_manifest"; then
    printf 'Could not list source files using the repository ignore rules.\n' >&2
    exit 1
fi
if ! git -C "$repo_root" ls-files \
    --cached \
    --ignored \
    --exclude-standard \
    -z \
    -- \
    "${src_pathspecs[@]}" >"$ignored_file_manifest"; then
    printf 'Could not identify tracked files matched by repository ignore rules.\n' >&2
    exit 1
fi

declare -A ignored_source_files=()
while IFS= read -r -d '' ignored_file; do
    ignored_source_files["$ignored_file"]=1
done <"$ignored_file_manifest"
rm -f -- "$ignored_file_manifest"

mkdir -p -- "$staging_root/src"
staged_directories=()
for directory in "${src_directories[@]}"; do
    directory_name=${directory%/}
    directory_name=${directory_name##*/}
    printf 'Preparing %s with Git ignore rules...\n' "$directory_name"
    mkdir -p -- "$staging_root/src/$directory_name"
    staged_directories+=("$staging_root/src/$directory_name")
done

included_count=0
while IFS= read -r -d '' source_file; do
    if [[ ${ignored_source_files["$source_file"]+ignored} ]]; then
        continue
    fi
    source_path="$repo_root/$source_file"
    if [[ -f $source_path || -L $source_path ]]; then
        printf '%s\0' "$source_file" >>"$file_manifest"
        ((included_count += 1))
    fi
done <"$raw_file_manifest"
rm -f -- "$raw_file_manifest"

if (( included_count > 0 )); then
    (
        cd -- "$repo_root"
        tar --null -cf - -T "$file_manifest"
    ) | tar -xf - -C "$staging_root"
fi
rm -f -- "$file_manifest"

staged_size=$(du -sh "$staging_root/src" | cut -f1)
printf 'Prepared %d directories (%s files, %s) using Git ignore rules.\n' \
    "${#staged_directories[@]}" "$included_count" "$staged_size"

symlink_path=$(find "$staging_root" -type l -print -quit)
if [[ -n $symlink_path ]]; then
    printf 'A source directory contains a symlink that scp may follow: %s\n' \
        "$symlink_path" >&2
    exit 1
fi

printf 'Sending directories to %s:~/apps/ with scp...\n' "$target"
scp \
    -o ConnectTimeout=10 \
    -o ServerAliveInterval=15 \
    -o ServerAliveCountMax=3 \
    -r \
    -- \
    "${staged_directories[@]}" \
    "${target}:~/apps/"
printf 'Copy complete.\n'
