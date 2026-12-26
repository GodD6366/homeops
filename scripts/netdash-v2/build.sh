#!/bin/bash
# 在隔离的工作目录固定上游版本，生成可离线部署的单页文件。
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
source_dir="$root/scripts/netdash-v2"
out="$root/public/netdash-v2"
rev=3677d934c55d20f2004f4b60a2ed0b8cf5340f35
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git init -q "$work"
cd "$work"
git fetch -q --depth=1 https://github.com/imetn/homelab-os.git "$rev"
git checkout -q FETCH_HEAD
git apply "$source_dir/homeops.patch"
git apply "$source_dir/private-floorplan.patch"
pnpm install --frozen-lockfile --ignore-scripts
mkdir -p src/brands
cp -R "$source_dir/brands/." src/brands/
cp -R "$source_dir/overlay/." src/
cp "$root/src/app/components/ConsoleLoading.tsx" "$root/src/app/components/console-loading.module.css" src/components/
node "$source_dir/sync-styles.mjs"
cp "$source_dir/entry.tsx.in" src/homeops.tsx
cp "$source_dir/floorplan.tsx.in" src/ThreeFloorplan.tsx
cp "$source_dir/xiaomi-model.tsx.in" src/XiaomiModel.tsx
cp "$source_dir/proxy.ts.in" src/homeopsProxy.ts
cp "$root/src/app/netdash/v2/telemetry.ts" src/telemetry.ts
cp "$root/src/app/netdash/v2/infra-overview.ts" src/infra-overview.ts
node_modules/.bin/tsc --noEmit
cp "$source_dir/bundle.mjs" bundle.mjs
node bundle.mjs "$out"
