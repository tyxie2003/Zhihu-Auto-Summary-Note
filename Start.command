#!/bin/bash
set -eu
cd -- "$(dirname -- "$0")"
if ! command -v python3 >/dev/null 2>&1; then
  echo '需要 Python 3.9 或更新版本。请先安装 Python，再重新打开这个文件。'
  echo '官方下载：https://www.python.org/downloads/macos/'
  read -r -p '按回车关闭。' _reply
  exit 1
fi
if ! python3 -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)'; then
  echo '当前 Python 版本太旧；请安装 Python 3.9 或更新版本。'
  read -r -p '按回车关闭。' _reply
  exit 1
fi
python3 app.py
