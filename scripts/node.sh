#!/bin/bash
set -eu
# Finder 启动的进程可能没有继承终端的 Homebrew 路径。
dirs="${PATH:-}:/opt/homebrew/bin:/usr/local/bin:"
while [[ -n "$dirs" ]]; do
  dir=${dirs%%:*}
  dirs=${dirs#*:}
  if [[ "$dir" == /* && -f "$dir/node" && -x "$dir/node" ]]; then
    exec "$dir/node" "$@"
  fi
done
# Finder 和宿主若清除了 PATH，使用安装时在私有目录记录的可执行文件。
cache="$HOME/Library/Caches/antigravity-next-prompt"
if [[ -d "$cache" && ! -L "$cache" && -O "$cache" && -L "$cache/node" &&
      -f "$cache/node" && -x "$cache/node" && "$(/usr/bin/stat -f %Lp "$cache")" == 700 ]]; then
  exec "$cache/node" "$@"
fi
echo 'Node.js 22 or later is required. Install Node.js and retry.' >&2
exit 127
