---
name: homeops
description: Operate HomeOps network management, smart home, AI usage and configuration, backups, access tokens and homepage through its authenticated API.
---

# HOMEOPS

This skill covers the modules exposed by the server. The `homeops` CLI calls
`/api/v1/capabilities/invoke`. Discover the available tools at runtime.

## Discover first

```bash
homeops capabilities --json                     # every module this token can see
homeops capabilities --domain netdash --json  # one module only
homeops describe netdash dashboard               # schema, scope, confirm requirement
```

A module missing from `capabilities` is either not granted to this token or disabled by a
feature flag. Do not guess verbs or arguments — ask the API.

## Call

```bash
homeops <domain> <verb> --data '{"...":"..."}'
```

- Add `--yes` for writes and dangerous calls: it sends `confirm:"CONFIRM"` and the server
  validates again. `--json` prints compact JSON; `--file <path>` reads params from a file.
- Credentials live in `~/.homeops/.env` (0600) as a single `HOMEOPS_API_TOKEN` covering every
  installed module; the CLI uses it for all domains. Never echo token values.
- Binary resolution: `$HOMEOPS_BIN` → `~/.local/bin/homeops` → this skill's `scripts/invoke.sh`.

## Modules

### home — homepage cards and widgets
Use `home:widgets:read` for read-only widgets and service listings. Card changes require
`home:services:write`. Card links accept HTTP(S) URLs and root-relative paths such as
`/admin/netdash/v2/speed`. Widget values are sanitized and cannot be used as credentials.

Typical: `homeops home widgets_list`.

### netdash — network dashboards and OpenWrt operations

Use `homeops netdash tailscale_status` for OpenWrt Tailscale state, addresses, advertised routes and peer counts. An owner signs in through LuCI → Services → Tailscale. Never request login URLs or authentication keys.

SSH enrollment is an admin-only action under Servers → Host settings. Use a dedicated key per host, compare the server fingerprint in the terminal before saving and never paste private keys into chat. The read-only `infra_hosts` capability can check configured nodes.
Scopes `netdash:read`, `netdash:write`.

- `wan_redial` triggers a REAL OpenWrt WAN redial and requires `--yes`.
- Inspect each tool's input schema and scope before changing a gateway, proxy, DNS, storage host or container.
- Use write access only for the requested action. Keep secrets out of tool output and require explicit approval for disruptive operations.

Use `homeops netdash dashboard` for OpenWrt WAN rates (B/s), recent WAN samples, router-wide connection count and limit, Nikki proxy status, ChinaDNS-NG status and AdGuard stats. Use `homeops netdash route_summary` for Mihomo connection counts and recent DNS activity. Use `homeops netdash firewall_summary` for OpenWrt zone and rule counts. These reflect configuration only. Use `gateway_status` to inspect the gateway before editing.

Read `homeops netdash device_limits` before changing limits. Device policies apply to direct WAN forwarding only. Sending all four limits as zero clears the policy.

Discover arguments using `homeops describe netdash <verb>` before invoking a tool. Keep actions within the requested device and service.

- For OpenWrt changes, inspect `gateway_status` and `gateway_snapshots`. After applying a change, verify connectivity with `gateway_probe`. Call `gateway_confirm` only when the new configuration works and the user authorized keeping it. Use `gateway_rollback` to cancel a pending change. Reboots and WAN reconnects interrupt connectivity.
- Inspect `adguard_settings`, `chinadns_status` and `clash_overview` before modifying DNS or proxy behavior. Examine `clash_groups`, `clash_rules` and `clash_subscriptions` to identify the exact target.
- Use `infra_hosts` for host IDs, then `server_metrics`, `drive_health`, `docker_overview` and `docker_inspect`. Redact secrets from container logs. Check the host and container before `docker_action`.
- Query `speedtest_status` first. Running a test or enabling a schedule consumes bandwidth and needs explicit permission.

### aiUsage — AI usage monitoring
Scope `aiUsage:read`. API keys are never returned in plaintext; reason about usage windows,
not credentials.

Typical: `homeops aiUsage summary`.

### aiConfig — OpenAI-compatible AI service config
Scopes `aiConfig:read`, `aiConfig:write`.

- `get` always masks the API key.
- `update` writes secrets encrypted server-side; never put secrets in logs or skill output.

Typical: `homeops aiConfig get`.

### backup — encrypted backups and WebDAV targets
Scopes `backup:read`, `backup:write`.

- `trigger` / `delete` / `restore_job` require `--yes`.
- `restore_job` only generates a single-use 15-minute command; the restore runs locally on
  the homeops host, not through this CLI.

Typical: `homeops backup list`.

### smartHome — Home Assistant telemetry and maintenance
Scope `smartHome:read`. Use `homeops smartHome overview` for readings and outstanding
tasks. Use `homeops describe smartHome search` for room, device and history filters.
Read brightness, color_temp_kelvin, current_position, temperature, current_temperature,
humidity, current_humidity, volume_level and percentage from details when available.
The optional controls field describes reported ranges and supported modes. It grants no
permission to operate devices. Distinguish sensor readings from configured setpoints.
Unknown states do not establish a device failure. Only the signed-in owner can operate
mapped lighting, curtains, climate, air treatment, refrigerator zones, drying racks,
speaker volume and ventilation in the interactive floor plan. CLI and MCP remain read-only.
Use `homeops smartHome share_status` to check whether a viewer link is active, whether it
shows live effects and when it expires (Unix milliseconds). Only the owner can create,
copy or revoke a link in the floor plan. Viewers can switch all layers, inspect dimensions,
wiring and linked construction photos. Live links also show current device readings,
lighting, curtain positions, airflow and connected AP clients. Both modes exclude device
controls, original entity identifiers, network addresses and history.

### features — feature flags
Scope `admin:features`. Disabling a module stops its pages, APIs and tasks but never deletes
data; `set` is reversible, so list state before changing it.

Typical: `homeops features list`.

### security — API tokens
Scope `admin:tokens`.

- `token_create` returns the plaintext exactly once — store it immediately, never echo it.
- Revocation is irreversible and requires `--yes`.

Typical: `homeops security tokens_list`.

## Module reference

| module | scope |
| --- | --- |
| `home` | `home:widgets:read`, `home:services:write` |
| `netdash` | `netdash:read`, `netdash:write` |
| `aiUsage` | `aiUsage:read` |
| `aiConfig` | `aiConfig:read`, `aiConfig:write` |
| `backup` | `backup:read`, `backup:write` |
| `smartHome` | `smartHome:read` |
| `features` | `admin:features` |
| `security` | `admin:tokens` |

One token holds the union of these scopes; `install-homeops.sh --modules a,b` narrows it.

## Troubleshooting

`401` invalid token · `403` missing scope or the module is disabled (the verb then disappears
from `capabilities --domain <module>`) · `400` arguments do not match `describe`.
