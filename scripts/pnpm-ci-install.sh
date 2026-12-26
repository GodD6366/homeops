#!/usr/bin/env bash
# Nixpacks / CI 用 pnpm install：frozen lockfile，失败后指数退避重试。
set -euo pipefail

MAX_ATTEMPTS="${PNPM_INSTALL_ATTEMPTS:-5}"

for i in $(seq 1 "$MAX_ATTEMPTS"); do
  if pnpm i --frozen-lockfile; then
    exit 0
  fi
  if [ "$i" -ge "$MAX_ATTEMPTS" ]; then
    echo "[pnpm-ci-install] failed after ${MAX_ATTEMPTS} attempts" >&2
    exit 1
  fi
  delay=$((i * 8))
  echo "[pnpm-ci-install] attempt ${i}/${MAX_ATTEMPTS} failed, retrying in ${delay}s..." >&2
  sleep "$delay"
done
