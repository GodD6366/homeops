#!/usr/bin/env bash
# 构建内置 Go 测速辅助工具（静态无 CGO 产物，默认输出到 build/homeops-speedtest）。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC_DIR="${ROOT_DIR}/tools/speedtest"
OUT_BIN="${SPEEDTEST_HELPER_OUT:-${ROOT_DIR}/build/homeops-speedtest}"

if ! command -v go >/dev/null 2>&1; then
  echo "[build-speedtest-helper] 未找到 go 工具链，请先安装 Go 1.22+" >&2
  exit 1
fi

mkdir -p "$(dirname "${OUT_BIN}")"
(
  cd "${SRC_DIR}"
  CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "${OUT_BIN}" .
)
chmod +x "${OUT_BIN}"
echo "[build-speedtest-helper] built ${OUT_BIN}"
