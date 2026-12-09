#!/usr/bin/env bash

set -euo pipefail

# 用法函数统一输出脚本的调用格式和目标示例，供参数错误时复用。
# Keep the invocation format and target example in one helper so argument errors stay consistent.
usage() {
    printf 'Usage: %s user@ip-address\n' "${0##*/}" >&2
    printf 'Example: %s pollen@192.168.1.31\n' "${0##*/}" >&2
}

# 校验目标参数数量和 user@host 格式，避免把不完整或格式错误的目标交给 scp。
# Validate the argument count and user@host format before passing the destination to scp.
if [[ $# -ne 1 ]]; then
    usage
    exit 2
fi

target=$1
if [[ ! $target =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9][A-Za-z0-9.-]*$ ]]; then
    printf 'Invalid target %q. Use the format user@ip-address.\n' "$target" >&2
    exit 2
fi

# 在开始准备文件前确认传输、忽略规则解析和暂存所需的命令均可用。
# Check that the transfer, ignore-rule, and staging tools are available before preparing files.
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

# 从脚本位置定位仓库，并枚举 src 下的一级项目目录；暂存区退出时会自动清理。
# Resolve the repository from this script, find each first-level src project, and remove the temporary staging area on exit.
repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
shopt -s nullglob
src_directories=("$repo_root"/src/*/)

if [[ ${#src_directories[@]} -eq 0 ]]; then
    printf 'No directories were found under %s/src.\n' "$repo_root" >&2
    exit 1
fi

staging_root=$(mktemp -d "${TMPDIR:-/tmp}/reachy-src-deploy.XXXXXX")
trap 'rm -rf -- "$staging_root"' EXIT

# 按当前 src 子目录构造 Git 路径规格，并分别收集未忽略文件与仍在索引中但匹配忽略规则的文件。
# Build Git pathspecs for the src projects, then list included files and tracked files that now match ignore rules.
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

# 预建目标目录结构；保留空的 src 项目目录，以便 scp 在设备端按原项目布局写入。
# Create the destination layout up front, preserving even empty src project directories for scp.
mkdir -p -- "$staging_root/src"
staged_directories=()
for directory in "${src_directories[@]}"; do
    directory_name=${directory%/}
    directory_name=${directory_name##*/}
    printf 'Preparing %s with Git ignore rules...\n' "$directory_name"
    mkdir -p -- "$staging_root/src/$directory_name"
    staged_directories+=("$staging_root/src/$directory_name")
done

# 汇总 Git 返回的候选文件，过滤掉被忽略的已跟踪文件，并以 NUL 分隔清单安全处理含空格等特殊字符的路径。
# Filter ignored tracked files from Git's candidates and use a NUL-delimited manifest so paths with spaces or special characters remain safe.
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

# 按清单打包到暂存区，并打印本次准备的目录、文件数和体积，方便观察传输准备进度。
# Archive the manifest into staging and report the directory count, file count, and size to make preparation progress visible.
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

# 拒绝包含符号链接的暂存结果，避免 scp 递归复制时跟随链接访问源目录之外的内容。
# Reject staged symlinks so recursive scp cannot follow links outside the prepared source tree.
symlink_path=$(find "$staging_root" -type l -print -quit)
if [[ -n $symlink_path ]]; then
    printf 'A source directory contains a symlink that scp may follow: %s\n' \
        "$symlink_path" >&2
    exit 1
fi

# 将已筛选并暂存的 src 项目目录复制到远端 ~/apps/；连接中断或传输失败时由 set -e 让脚本报错退出。
# Copy the filtered staged src projects to remote ~/apps/; set -e makes connection or transfer failures stop the script.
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
