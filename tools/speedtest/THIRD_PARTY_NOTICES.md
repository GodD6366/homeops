# Third-Party Notices

This directory incorporates and adapts speedtest worker code from upstream open-source projects:

1. **HomeLab OS** (`https://github.com/imetn/homelab-os`)
   - Pinned revision: `3677d934c55d20f2004f4b60a2ed0b8cf5340f35`
   - Reused/adapted files:
     - `agent/internal/gateway/wan_speed.go`
     - `agent/internal/gateway/proxy_speed.go`
     - `agent/internal/gateway/speed_traffic.go`
     - `agent/internal/model/telemetry.go` (speedtest structs)
     - `agent/internal/config/site_proxy.go` (`SpeedTestConfig`)
     - `src/features/speed/speedCurve.ts` (adapted in `src/app/netdash/v2/speed-curve.ts`)
   - License: MIT + NO CLAUDE License (`MITNC-1.0`), full text preserved in [`LICENSE`](./LICENSE).

2. **speedtest-go** (`https://github.com/showwin/speedtest-go`)
   - Version: `v1.7.10`
   - License: MIT License (Copyright (c) 2016 showwin).
