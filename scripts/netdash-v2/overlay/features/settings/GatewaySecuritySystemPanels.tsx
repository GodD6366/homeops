import { useMemo, useState, type FormEvent } from "react";
import { DeviceIcon } from "../../components/DeviceIcon";
import { Button, IconButton, ToggleSwitch } from "../../components/ui/Primitives";
import {
  IconArrowUpRight as ArrowUpRight,
  IconCamera as Camera,
  IconPencil as Pencil,
  IconPlus as Plus,
  IconPower as Power,
  IconRefresh as RefreshCw,
  IconRotateCcw as RotateCcw,
  IconSearch as Search,
  IconTrash as Trash2,
} from "../../components/v5/KubaiIcons";
import { CapsuleSeg, UniFiCheckbox, UniFiSelect } from "../../components/v5/UniFiPrimitives";
import type { ClientDevice } from "../../types/network";
import {
  DOMAIN_LABELS,
  formatBytesZh,
  formatTimeZh,
  formatUptimeZh,
  postGatewayAction,
  TARGET_LABELS,
} from "./gatewayApi";
import type { GatewayPanelActions } from "./GatewayNetworkPanels";
import {
  ADDRESS_FAMILIES,
  FIREWALL_RULE_PROTOS,
  FIREWALL_TARGETS,
  REDIRECT_PROTOS,
  SNAPSHOT_DOMAINS,
  type AddressFamily,
  type FirewallRuleProto,
  type FirewallTarget,
  type GatewayFirewallRule,
  type GatewayFirewallRuleInput,
  type GatewayOverviewResponse,
  type GatewayPortForward,
  type GatewayPortForwardInput,
  type GatewaySnapshotSummary,
  type RedirectProto,
  type SnapshotDomain,
} from "./gatewayTypes";

function isPrivateLanHostIp(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if (a > 255 || b > 255 || c > 255 || d < 2 || d > 254) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * 端口转发面板（沿用原版 PortForwardPanel 的 ui-panel / CapsuleSeg / UniFiSelect / ToggleSwitch，接入 /api/netdash/gateway）。
 */
export function GatewayPortForwardSection({
  overview,
  clients,
  actions,
}: {
  overview: GatewayOverviewResponse;
  clients: ClientDevice[];
  actions: GatewayPanelActions;
}) {
  const zoneNames = useMemo(() => overview.zones.map((z) => z.name), [overview.zones]);
  const defaultSrc = zoneNames.includes("wan") ? "wan" : (zoneNames[0] ?? "wan");
  const defaultDest = zoneNames.includes("lan") ? "lan" : (zoneNames[0] ?? "lan");

  const [query, setQuery] = useState("");
  const [openForm, setOpenForm] = useState(false);
  const [editId, setEditId] = useState("");
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [src, setSrc] = useState(defaultSrc);
  const [dest, setDest] = useState(defaultDest);
  const [proto, setProto] = useState<RedirectProto>("tcp");
  const [srcDport, setSrcDport] = useState("");
  const [destIp, setDestIp] = useState("");
  const [destPort, setDestPort] = useState("");
  const [reflection, setReflection] = useState(true);
  const [family, setFamily] = useState<AddressFamily>("ipv4");

  const lanClients = useMemo(
    () =>
      clients
        .filter((c) => isPrivateLanHostIp(c.ip))
        .sort((a, b) => Number(b.online) - Number(a.online) || (a.alias || a.name).localeCompare(b.alias || b.name)),
    [clients],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return overview.forwards.filter(
      (r) => !q || [r.name, r.src, r.dest, r.proto, r.srcDport, r.destIp, r.destPort].join(" ").toLowerCase().includes(q),
    );
  }, [overview.forwards, query]);

  const resetForm = () => {
    setEditId("");
    setName("");
    setEnabled(true);
    setSrc(defaultSrc);
    setDest(defaultDest);
    setProto("tcp");
    setSrcDport("");
    setDestIp("");
    setDestPort("");
    setReflection(true);
    setFamily("ipv4");
    setOpenForm(false);
  };

  const startEdit = (item: GatewayPortForward) => {
    setEditId(item.id);
    setName(item.name);
    setEnabled(item.enabled);
    setSrc(item.src);
    setDest(item.dest);
    setProto(item.proto);
    setSrcDport(item.srcDport);
    setDestIp(item.destIp);
    setDestPort(item.destPort);
    setReflection(item.reflection);
    setFamily(item.family);
    setOpenForm(true);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const rule: GatewayPortForwardInput = {
      id: editId || undefined,
      name: name.trim(),
      enabled,
      src,
      dest,
      proto,
      srcDport: srcDport.trim(),
      destIp: destIp.trim(),
      destPort: destPort.trim() || undefined,
      reflection,
      family,
    };
    actions.onOpenConfirm({
      title: editId ? `更新端口转发「${rule.name}」` : `新增端口转发「${rule.name}」`,
      description: "将写入 OpenWrt firewall.@redirect 并开启超时自动回滚保护。",
      defaultReason: editId ? `更新端口转发 ${rule.name}` : `新增端口转发 ${rule.name}`,
      confirmLabel: "应用并开启回滚保护",
      danger: rule.enabled && rule.src.toLowerCase() === "wan",
      supportsRollbackTimeout: true,
      warnings:
        rule.enabled && rule.src.toLowerCase() === "wan"
          ? [`将对外网开放端口 ${rule.srcDport} (${rule.proto}) 并转发到内网 ${rule.destIp}:${rule.destPort || rule.srcDport}`]
          : [],
      previewLines: [
        `${rule.src}:${rule.srcDport} (${rule.proto}) → ${rule.dest} ${rule.destIp}:${rule.destPort || rule.srcDport}`,
        `状态：${rule.enabled ? "启用" : "停用"} · NAT 回环：${rule.reflection ? "开启" : "关闭"}`,
      ],
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "upsert-forward",
          rule,
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        resetForm();
        await actions.onReload(undefined, true);
      },
    });
  };

  const handleToggle = (item: GatewayPortForward) => {
    const nextEnabled = !item.enabled;
    actions.onOpenConfirm({
      title: `${nextEnabled ? "启用" : "停用"}端口转发「${item.name}」`,
      description: "切换该条 DNAT 规则并开启超时自动回滚保护。",
      defaultReason: `${nextEnabled ? "启用" : "停用"}端口转发 ${item.name}`,
      confirmLabel: "确认应用",
      danger: nextEnabled && item.src.toLowerCase() === "wan",
      supportsRollbackTimeout: true,
      warnings: [],
      previewLines: [`${item.src}:${item.srcDport} → ${item.destIp}:${item.destPort || item.srcDport}`],
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "upsert-forward",
          rule: {
            id: item.id,
            name: item.name,
            enabled: nextEnabled,
            src: item.src,
            dest: item.dest,
            proto: item.proto,
            srcDport: item.srcDport,
            destIp: item.destIp,
            destPort: item.destPort || undefined,
            reflection: item.reflection,
            family: item.family,
          },
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        await actions.onReload(undefined, true);
      },
    });
  };

  const handleDelete = (item: GatewayPortForward) => {
    actions.onOpenConfirm({
      title: `删除端口转发「${item.name}」`,
      description: "删除后将停止该端口映射，支持自动快照与超时回滚保护。",
      defaultReason: `删除端口转发 ${item.name}`,
      confirmLabel: "确认删除并应用",
      danger: true,
      supportsRollbackTimeout: true,
      warnings: [],
      previewLines: [`${item.src}:${item.srcDport} (${item.proto}) → ${item.destIp}:${item.destPort || item.srcDport}`],
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "delete-forward",
          id: item.id,
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        if (editId === item.id) resetForm();
        await actions.onReload(undefined, true);
      },
    });
  };

  return (
    <section className="ui-panel max-w-[920px] overflow-hidden">
      <div className="ui-hairline-b flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="flex items-center gap-2">
          <h3 className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">端口转发</h3>
          <span className="u5-mono text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{overview.forwards.length} 条</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="u5-search !h-[30px] !w-[160px] sm:!w-[200px]">
            <Search size={13} className="shrink-0 text-[var(--u5-ink-3)]" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索名称 / 端口 / IP" aria-label="筛选端口转发" />
          </div>
          <Button
            variant="secondary"
            disabled={actions.locked || actions.busy}
            onClick={() => {
              if (openForm) resetForm();
              else {
                setSrc(defaultSrc);
                setDest(defaultDest);
                setOpenForm(true);
              }
            }}
          >
            <Plus size={12} />
            <span>{openForm ? "收起" : "新增"}</span>
          </Button>
          <IconButton aria-label="刷新端口转发" disabled={actions.busy} onClick={() => void actions.onReload(undefined, true)}>
            <RefreshCw size={13} />
          </IconButton>
        </div>
      </div>

      {openForm && (
        <form onSubmit={handleSubmit} className="ui-hairline-b space-y-3 bg-[var(--u5-subtle)]/40 p-4">
          <div className="flex items-center justify-between">
            <span className="text-[length:var(--u5-fs-sm)] font-semibold text-[var(--u5-ink)]">
              {editId ? "编辑端口转发" : "新增端口转发"}
            </span>
            {editId && <Button variant="ghost" onClick={resetForm}>取消编辑</Button>}
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label htmlFor="u5-pf-name" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">规则名称 *</label>
              <input id="u5-pf-name" required maxLength={64} placeholder="例如 WireGuard / NAS" value={name} onChange={(e) => setName(e.target.value)} className="u5-input" />
            </div>
            <div>
              <span className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">协议</span>
              <CapsuleSeg
                value={proto}
                onChange={setProto}
                options={REDIRECT_PROTOS.map((p) => ({ id: p, label: p === "tcp udp" ? "TCP+UDP" : p.toUpperCase() }))}
                className="w-full [&_button]:flex-1"
              />
            </div>
            <div>
              <span className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">源安全域</span>
              <UniFiSelect
                ariaLabel="源安全域"
                className="w-full"
                value={src}
                onChange={setSrc}
                options={(zoneNames.length > 0 ? zoneNames : ["wan"]).map((z) => ({ value: z, label: z }))}
              />
            </div>
            <div>
              <span className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">目标安全域</span>
              <UniFiSelect
                ariaLabel="目标安全域"
                className="w-full"
                value={dest}
                onChange={setDest}
                options={(zoneNames.length > 0 ? zoneNames : ["lan"]).map((z) => ({ value: z, label: z }))}
              />
            </div>
            <div>
              <label htmlFor="u5-pf-ext" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">外部端口 / 范围 *</label>
              <input id="u5-pf-ext" required placeholder="8443 或 10000-10010" value={srcDport} onChange={(e) => setSrcDport(e.target.value)} className="u5-input u5-mono" />
            </div>
            <div>
              <label htmlFor="u5-pf-int" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">内网端口（留空同外部）</label>
              <input id="u5-pf-int" placeholder="同外部端口" value={destPort} onChange={(e) => setDestPort(e.target.value)} className="u5-input u5-mono" />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="u5-pf-ip" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">目标设备内网 IP *</label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input id="u5-pf-ip" required placeholder="192.0.2.10" value={destIp} onChange={(e) => setDestIp(e.target.value)} className="u5-input u5-mono" />
                {lanClients.length > 0 && (
                  <UniFiSelect
                    ariaLabel="从在线设备快选"
                    className="w-full"
                    value={lanClients.some((c) => c.ip === destIp) ? destIp : ""}
                    onChange={(next) => { if (next) setDestIp(next); }}
                    options={[
                      { value: "", label: "从在线/历史设备快选" },
                      ...lanClients.map((c) => ({
                        value: c.ip,
                        label: `${c.alias || c.name} (${c.ip})`,
                        icon: <DeviceIcon kind={c.kind} size={18} dim={!c.online} />,
                      })),
                    ]}
                  />
                )}
              </div>
            </div>
            <div>
              <span className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">地址族</span>
              <UniFiSelect
                ariaLabel="地址族"
                className="w-full"
                value={family}
                onChange={setFamily}
                options={ADDRESS_FAMILIES.map((f) => ({ value: f, label: f }))}
              />
            </div>
            <div className="flex flex-wrap items-center gap-4 self-end pb-1 text-[length:var(--u5-fs-sm)]">
              <div className="flex items-center gap-2">
                <ToggleSwitch checked={enabled} onChange={() => setEnabled((v) => !v)} ariaLabel="启用此规则" />
                <span>启用</span>
              </div>
              <div className="flex items-center gap-2">
                <ToggleSwitch checked={reflection} onChange={() => setReflection((v) => !v)} ariaLabel="NAT 回环" />
                <span>NAT 回环</span>
              </div>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button type="submit" variant="primary" disabled={actions.locked || actions.busy || !name.trim() || !srcDport.trim() || !destIp.trim()}>
              {editId ? "保存修改" : "保存并应用"}
            </Button>
          </div>
        </form>
      )}

      {filtered.length === 0 ? (
        <div className="px-4 py-6 text-center text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
          {overview.forwards.length ? "没有匹配的端口转发规则" : "暂无端口转发规则"}
        </div>
      ) : (
        <div className="divide-y divide-[var(--u5-hairline)]">
          {filtered.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[length:var(--u5-fs-base)]">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium text-[var(--u5-ink)]">{r.name || r.id}</span>
                  <span className="u5-badge u5-mono bg-[var(--u5-subtle)] uppercase text-[var(--u5-ink-2)]">{r.proto}</span>
                  {r.hasAdvancedFields && (
                    <span className="u5-badge bg-[var(--u5-selected)] text-[var(--u5-blue)]">含扩展属性</span>
                  )}
                </div>
                <div className="u5-mono mt-0.5 truncate text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
                  {r.src.toUpperCase()} :{r.srcDport || "*"} → {r.dest.toUpperCase()} {r.destIp}:{r.destPort || r.srcDport || "*"}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <ToggleSwitch
                  checked={r.enabled}
                  disabled={actions.locked || actions.busy}
                  ariaLabel={`切换 ${r.name || r.id}`}
                  onChange={() => handleToggle(r)}
                />
                <Button variant="ghost" disabled={actions.locked || actions.busy} onClick={() => startEdit(r)}>
                  <Pencil size={12} />
                </Button>
                <Button variant="ghost" disabled={actions.locked || actions.busy} onClick={() => handleDelete(r)}>
                  <Trash2 size={12} />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * 安全与防火墙规则面板（保留原版 FirewallZoneSection 三卡与安全域矩阵入口，并接入真实 firewall.@rule 读写）。
 */
export function GatewayFirewallSection({
  overview,
  actions,
  onOpenPortForward,
}: {
  overview: GatewayOverviewResponse;
  actions: GatewayPanelActions;
  onOpenPortForward: () => void;
}) {
  const zoneNames = useMemo(() => overview.zones.map((z) => z.name), [overview.zones]);
  const [query, setQuery] = useState("");
  const [targetFilter, setTargetFilter] = useState("");
  const [openForm, setOpenForm] = useState(false);
  const [editId, setEditId] = useState("");
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [src, setSrc] = useState("wan");
  const [dest, setDest] = useState("");
  const [proto, setProto] = useState<FirewallRuleProto>("tcp");
  const [family, setFamily] = useState<AddressFamily>("any");
  const [srcIp, setSrcIp] = useState("");
  const [srcPort, setSrcPort] = useState("");
  const [destIp, setDestIp] = useState("");
  const [destPort, setDestPort] = useState("");
  const [target, setTarget] = useState<FirewallTarget>("ACCEPT");

  const enabledCount = overview.firewallRules.filter((r) => r.enabled).length;
  const blockCount = overview.firewallRules.filter((r) => r.enabled && r.target !== "ACCEPT").length;
  const disabledCount = overview.firewallRules.filter((r) => !r.enabled).length;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return overview.firewallRules.filter((r) => {
      if (targetFilter && r.target !== targetFilter) return false;
      if (!q) return true;
      return [r.name, r.src, r.dest, r.proto, r.srcIp, r.srcPort, r.destIp, r.destPort, r.rawTarget]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [overview.firewallRules, query, targetFilter]);

  const zoneOptions = useMemo(
    () => [
      { value: "", label: "网关本机" },
      { value: "*", label: "任意区域 (*)" },
      ...zoneNames.map((z) => ({ value: z, label: z })),
    ],
    [zoneNames],
  );

  const resetForm = () => {
    setEditId("");
    setName("");
    setEnabled(true);
    setSrc(zoneNames.includes("wan") ? "wan" : "");
    setDest("");
    setProto("tcp");
    setFamily("any");
    setSrcIp("");
    setSrcPort("");
    setDestIp("");
    setDestPort("");
    setTarget("ACCEPT");
    setOpenForm(false);
  };

  const startEdit = (item: GatewayFirewallRule) => {
    setEditId(item.id);
    setName(item.name);
    setEnabled(item.enabled);
    setSrc(item.src);
    setDest(item.dest);
    setProto(item.proto);
    setFamily(item.family);
    setSrcIp(item.srcIp);
    setSrcPort(item.srcPort);
    setDestIp(item.destIp);
    setDestPort(item.destPort);
    setTarget(item.target);
    setOpenForm(true);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const rule: GatewayFirewallRuleInput = {
      id: editId || undefined,
      name: name.trim(),
      enabled,
      src,
      dest,
      proto,
      family,
      srcIp: srcIp.trim() || undefined,
      srcPort: srcPort.trim() || undefined,
      destIp: destIp.trim() || undefined,
      destPort: destPort.trim() || undefined,
      target,
    };
    const lockRisk =
      rule.enabled && (rule.target === "DROP" || rule.target === "REJECT") && (rule.src === "lan" || rule.src === "*") && rule.dest === "";
    actions.onOpenConfirm({
      title: editId ? `更新防火墙规则「${rule.name}」` : `新增防火墙规则「${rule.name}」`,
      description: "仅更新白名单字段（保留系统扩展属性），应用时自动开启超时回滚保护。",
      defaultReason: editId ? `更新防火墙规则 ${rule.name}` : `新增防火墙规则 ${rule.name}`,
      confirmLabel: "应用并开启回滚保护",
      danger: lockRisk || rule.target !== "ACCEPT",
      supportsRollbackTimeout: true,
      requireAcknowledgeText: lockRisk
        ? "我已了解该规则可能阻断 LAN 至路由器本机的管理连接，并依赖超时自动回滚恢复"
        : undefined,
      warnings: lockRisk
        ? ["高危警告：拒绝/丢弃来自 LAN 到路由器本机的访问可能导致 ubus 管理失联，超时后路由器将自动回滚"]
        : [],
      previewLines: [
        `${rule.src || "网关"} → ${rule.dest || "网关"} · ${rule.proto.toUpperCase()} (${rule.family})`,
        `动作：${TARGET_LABELS[rule.target]} · 状态：${rule.enabled ? "启用" : "停用"}`,
        [rule.srcIp && `源 ${rule.srcIp}`, rule.srcPort && `源口 ${rule.srcPort}`, rule.destIp && `目标 ${rule.destIp}`, rule.destPort && `目标口 ${rule.destPort}`]
          .filter(Boolean)
          .join(" · "),
      ].filter(Boolean),
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "upsert-firewall-rule",
          rule,
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        resetForm();
        await actions.onReload(undefined, true);
      },
    });
  };

  const handleToggle = (item: GatewayFirewallRule) => {
    const nextEnabled = !item.enabled;
    actions.onOpenConfirm({
      title: `${nextEnabled ? "启用" : "停用"}防火墙规则「${item.name}」`,
      description: "将重载 OpenWrt 防火墙并开启超时回滚保护。",
      defaultReason: `${nextEnabled ? "启用" : "停用"}防火墙规则 ${item.name}`,
      confirmLabel: "确认应用",
      danger: item.target !== "ACCEPT",
      supportsRollbackTimeout: true,
      warnings: [],
      previewLines: [`${item.src || "网关"} → ${item.dest || "网关"} · ${item.rawTarget}`],
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "upsert-firewall-rule",
          rule: {
            id: item.id,
            name: item.name,
            enabled: nextEnabled,
            src: item.src,
            dest: item.dest,
            proto: item.proto,
            family: item.family,
            srcIp: item.srcIp || undefined,
            srcPort: item.srcPort || undefined,
            destIp: item.destIp || undefined,
            destPort: item.destPort || undefined,
            target: item.target,
          },
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        await actions.onReload(undefined, true);
      },
    });
  };

  const handleDelete = (item: GatewayFirewallRule) => {
    actions.onOpenConfirm({
      title: `删除防火墙规则「${item.name}」`,
      description: "删除前自动保存快照并开启超时自动回滚保护。",
      defaultReason: `删除防火墙规则 ${item.name}`,
      confirmLabel: "确认删除并应用",
      danger: true,
      supportsRollbackTimeout: true,
      warnings: item.hasAdvancedFields ? ["该规则带有扩展属性（如时间窗/限速/地址集），请确认需要删除"] : [],
      previewLines: [`${item.src || "网关"} → ${item.dest || "网关"} · ${item.rawTarget}`],
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "delete-firewall-rule",
          id: item.id,
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        if (editId === item.id) resetForm();
        await actions.onReload(undefined, true);
      },
    });
  };

  return (
    <div className="flex max-w-[920px] flex-col gap-5">
      <section className="u5-m-card flex flex-col gap-4 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <span className="u5-sec-title">区域防火墙与访问规则</span>
            <span className="u5-mono text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
              {overview.zones.length} 个安全域 · {overview.firewallRules.length} 条访问规则
            </span>
          </div>
          <a href="/admin/netdash/v2/policy" target="_parent" className="u5-btn u5-btn-secondary">
            <span>管理安全域矩阵</span>
            <ArrowUpRight size={13} />
          </a>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-[var(--u5-r-panel)] border border-[var(--u5-hairline)] bg-[var(--u5-surface)] px-3.5 py-3">
            <div className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">已启用</div>
            <div className="u5-mono mt-1 text-[length:var(--u5-fs-lg)] font-semibold text-[var(--u5-ok)]">{enabledCount}</div>
          </div>
          <div className="rounded-[var(--u5-r-panel)] border border-[var(--u5-hairline)] bg-[var(--u5-surface)] px-3.5 py-3">
            <div className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">拒绝 / 丢弃</div>
            <div className="u5-mono mt-1 text-[length:var(--u5-fs-lg)] font-semibold text-[var(--u5-bad)]">{blockCount}</div>
          </div>
          <div className="rounded-[var(--u5-r-panel)] border border-[var(--u5-hairline)] bg-[var(--u5-surface)] px-3.5 py-3">
            <div className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">已停用</div>
            <div className="u5-mono mt-1 text-[length:var(--u5-fs-lg)] font-semibold text-[var(--u5-ink-2)]">{disabledCount}</div>
          </div>
        </div>

        {overview.zones.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {overview.zones.map((z) => (
              <span key={z.id} className="u5-badge u5-mono bg-[var(--u5-subtle)] text-[var(--u5-ink-2)]">
                {z.name} ({z.networks.join(",") || "—"}) · IN {z.input} / OUT {z.output} / FWD {z.forward}
              </span>
            ))}
          </div>
        )}
      </section>

      <section className="ui-panel overflow-hidden">
        <div className="ui-hairline-b flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="flex items-center gap-2">
            <h3 className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">访问规则明细</h3>
            <span className="u5-mono text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{filtered.length} / {overview.firewallRules.length}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="u5-search !h-[30px] !w-[160px] sm:!w-[190px]">
              <Search size={13} className="shrink-0 text-[var(--u5-ink-3)]" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索规则 / 区域 / 端口" aria-label="筛选防火墙规则" />
            </div>
            <UniFiSelect
              ariaLabel="按动作筛选"
              value={targetFilter}
              onChange={setTargetFilter}
              options={[
                { value: "", label: "全部动作" },
                ...FIREWALL_TARGETS.map((t) => ({ value: t, label: t })),
              ]}
            />
            <Button
              variant="secondary"
              disabled={actions.locked || actions.busy}
              onClick={() => {
                if (openForm) resetForm();
                else setOpenForm(true);
              }}
            >
              <Plus size={12} />
              <span>{openForm ? "收起" : "新增"}</span>
            </Button>
          </div>
        </div>

        {openForm && (
          <form onSubmit={handleSubmit} className="ui-hairline-b space-y-3 bg-[var(--u5-subtle)]/40 p-4">
            <div className="flex items-center justify-between">
              <span className="text-[length:var(--u5-fs-sm)] font-semibold text-[var(--u5-ink)]">
                {editId ? "编辑防火墙规则" : "新增防火墙规则"}
              </span>
              {editId && <Button variant="ghost" onClick={resetForm}>取消编辑</Button>}
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label htmlFor="u5-fw-name" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">规则名称 *</label>
                <input id="u5-fw-name" required maxLength={64} placeholder="例如 允许访问管理端口" value={name} onChange={(e) => setName(e.target.value)} className="u5-input" />
              </div>
              <div>
                <span className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">匹配动作</span>
                <UniFiSelect
                  ariaLabel="匹配动作"
                  className="w-full"
                  value={target}
                  onChange={setTarget}
                  options={FIREWALL_TARGETS.map((t) => ({ value: t, label: TARGET_LABELS[t] }))}
                />
              </div>
              <div>
                <span className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">源安全域</span>
                <UniFiSelect ariaLabel="源安全域" className="w-full" value={src} onChange={setSrc} options={zoneOptions} />
              </div>
              <div>
                <span className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">目标安全域</span>
                <UniFiSelect ariaLabel="目标安全域" className="w-full" value={dest} onChange={setDest} options={zoneOptions} />
              </div>
              <div>
                <span className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">协议</span>
                <UniFiSelect
                  ariaLabel="协议"
                  className="w-full"
                  value={proto}
                  onChange={setProto}
                  options={FIREWALL_RULE_PROTOS.map((p) => ({ value: p, label: p.toUpperCase() }))}
                />
              </div>
              <div>
                <label htmlFor="u5-fw-sip" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">源 IP / CIDR</label>
                <input id="u5-fw-sip" placeholder="可选，如 192.0.2.0/24" value={srcIp} onChange={(e) => setSrcIp(e.target.value)} className="u5-input u5-mono" />
              </div>
              <div>
                <label htmlFor="u5-fw-sport" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">源端口</label>
                <input id="u5-fw-sport" placeholder="可选" value={srcPort} onChange={(e) => setSrcPort(e.target.value)} className="u5-input u5-mono" />
              </div>
              <div>
                <span className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">地址族</span>
                <UniFiSelect
                  ariaLabel="地址族"
                  className="w-full"
                  value={family}
                  onChange={setFamily}
                  options={ADDRESS_FAMILIES.map((f) => ({ value: f, label: f }))}
                />
              </div>
              <div>
                <label htmlFor="u5-fw-dip" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">目标 IP / CIDR</label>
                <input id="u5-fw-dip" placeholder="可选" value={destIp} onChange={(e) => setDestIp(e.target.value)} className="u5-input u5-mono" />
              </div>
              <div>
                <label htmlFor="u5-fw-dport" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">目标端口 / 范围</label>
                <input id="u5-fw-dport" placeholder="如 443 或 8000-8080" value={destPort} onChange={(e) => setDestPort(e.target.value)} className="u5-input u5-mono" />
              </div>
              <div className="flex items-center gap-2 self-end pb-1 text-[length:var(--u5-fs-sm)]">
                <ToggleSwitch checked={enabled} onChange={() => setEnabled((v) => !v)} ariaLabel="启用此防火墙规则" />
                <span>启用规则</span>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button type="submit" variant="primary" disabled={actions.locked || actions.busy || !name.trim()}>
                {editId ? "保存修改" : "保存并应用"}
              </Button>
            </div>
          </form>
        )}

        {filtered.length === 0 ? (
          <div className="px-4 py-6 text-center text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
            {overview.firewallRules.length ? "没有匹配的防火墙规则" : "暂无自定义防火墙访问规则"}
          </div>
        ) : (
          <div className="divide-y divide-[var(--u5-hairline)]">
            {filtered.map((r) => {
              const conds = [
                r.proto.toUpperCase(),
                r.family !== "any" ? r.family : "",
                r.srcIp && `源 ${r.srcIp}`,
                r.srcPort && `源口 ${r.srcPort}`,
                r.destIp && `目标 ${r.destIp}`,
                r.destPort && `目标口 ${r.destPort}`,
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[length:var(--u5-fs-sm)]">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-[var(--u5-ink)]">{r.name}</span>
                      <span
                        className={`u5-badge u5-mono ${
                          r.target === "ACCEPT"
                            ? "bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]"
                            : "bg-[var(--u5-bad-soft)] text-[var(--u5-bad)]"
                        }`}
                      >
                        {r.rawTarget}
                      </span>
                      {r.hasAdvancedFields && (
                        <span className="u5-badge bg-[var(--u5-selected)] text-[var(--u5-blue)]">含扩展属性</span>
                      )}
                    </div>
                    <div className="u5-mono mt-0.5 flex flex-wrap gap-x-2 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                      <span>
                        {r.src || "网关"} → {r.dest || "网关"}
                      </span>
                      {conds && <span>· {conds}</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <ToggleSwitch
                      checked={r.enabled}
                      disabled={actions.locked || actions.busy}
                      ariaLabel={`切换 ${r.name}`}
                      onChange={() => handleToggle(r)}
                    />
                    <Button variant="ghost" disabled={actions.locked || actions.busy} onClick={() => startEdit(r)}>
                      <Pencil size={12} />
                    </Button>
                    <Button variant="ghost" disabled={actions.locked || actions.busy} onClick={() => handleDelete(r)}>
                      <Trash2 size={12} />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="u5-m-card flex flex-wrap items-center justify-between gap-3 p-4 lg:!rounded-none lg:!border-0 lg:!border-t lg:!border-[var(--u5-hairline)] lg:!bg-transparent lg:px-0 lg:pb-0 lg:pt-5 lg:!shadow-none">
        <span className="text-[length:var(--u5-fs-base)] font-semibold text-[var(--u5-ink)]">端口转发 (DNAT)</span>
        <Button variant="secondary" onClick={onOpenPortForward}>
          <span>前往端口转发</span>
          <ArrowUpRight size={13} />
        </Button>
      </section>
    </div>
  );
}

/**
 * 配置快照面板（对应原版 systemBackupSlot 的快照管理，接入 /api/netdash/gateway）。
 */
export function GatewaySnapshotsSection({
  overview,
  actions,
}: {
  overview: GatewayOverviewResponse;
  actions: GatewayPanelActions;
}) {
  const [label, setLabel] = useState("");
  const [reason, setReason] = useState("");
  const [creating, setCreating] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [domainsBySnap, setDomainsBySnap] = useState<Record<string, SnapshotDomain[]>>({});

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!label.trim() || creating) return;
    setCreating(true);
    try {
      const res = await postGatewayAction<{ message?: string }>({
        action: "create-snapshot",
        label: label.trim(),
        reason: reason.trim() || undefined,
      });
      actions.onNotice({ tone: "ok", text: res.message || "配置快照已保存" });
      setLabel("");
      setReason("");
      await actions.onReload(undefined, true);
    } catch (err) {
      actions.onNotice({ tone: "err", text: err instanceof Error ? err.message : "创建快照失败" });
    } finally {
      setCreating(false);
    }
  };

  const toggleDomain = (snapId: string, domain: SnapshotDomain, defaults: SnapshotDomain[]) => {
    setDomainsBySnap((prev) => {
      const current = prev[snapId] ?? defaults;
      const next = current.includes(domain) ? current.filter((d) => d !== domain) : [...current, domain];
      return { ...prev, [snapId]: next };
    });
  };

  const handleRestore = (snap: GatewaySnapshotSummary) => {
    const selected = domainsBySnap[snap.id] ?? snap.domains;
    if (selected.length === 0) {
      actions.onNotice({ tone: "err", text: "请至少勾选一个要恢复的配置域" });
      return;
    }
    actions.onOpenConfirm({
      title: `恢复快照「${snap.label}」`,
      description: "将按勾选的配置域还原 OpenWrt 配置，恢复前会自动备份当前配置并启用超时回滚保护。",
      defaultReason: `从快照 ${snap.label} 恢复 (${selected.map((d) => DOMAIN_LABELS[d]).join("、")})`,
      confirmLabel: "恢复并开启回滚保护",
      danger: true,
      supportsRollbackTimeout: true,
      warnings: [
        "所选域的路由器配置将被快照内容覆盖（PPPoE 密码不会覆盖）",
        "若恢复后失联，请等待超时后路由器自动回滚",
      ],
      previewLines: [
        `快照时间：${formatTimeZh(snap.createdAt)}`,
        `恢复域：${selected.map((d) => DOMAIN_LABELS[d]).join("、")}`,
        `摘要：WAN ${snap.summary.wanProto} · LAN ${snap.summary.lanIp} · 租约 ${snap.summary.leaseCount} · 转发 ${snap.summary.forwardCount} · 防火墙 ${snap.summary.firewallRuleCount}`,
      ],
      onExecute: async ({ reason: r, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "restore-snapshot",
          snapshotId: snap.id,
          domains: selected,
          reason: r,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        await actions.onReload(undefined, true);
      },
    });
  };

  const handleDelete = (snap: GatewaySnapshotSummary) => {
    actions.onOpenConfirm({
      title: `删除快照「${snap.label}」`,
      description: "仅删除本地数据库保存的历史快照，不影响路由器当前运行配置。",
      defaultReason: `删除历史快照 ${snap.label}`,
      confirmLabel: "确认删除",
      danger: true,
      supportsRollbackTimeout: false,
      warnings: [],
      previewLines: [`${snap.id} · ${formatTimeZh(snap.createdAt)}`],
      onExecute: async () => {
        const res = await postGatewayAction<{ message?: string }>({
          action: "delete-snapshot",
          snapshotId: snap.id,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message || "快照已删除" });
        await actions.onReload(undefined, true);
      },
    });
  };

  return (
    <section className="u5-m-card flex flex-col gap-3 p-4 lg:!rounded-none lg:!border-0 lg:!border-t lg:!border-[var(--u5-hairline)] lg:!bg-transparent lg:px-0 lg:pb-0 lg:pt-5 lg:!shadow-none">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="u5-sec-title">配置快照（{overview.snapshots.length} / 20）</h2>
          <p className="mt-0.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
            每次配置写入前自动捕获脱敏快照（不含密码），支持按域精准恢复并带超时回滚保护。
          </p>
        </div>
      </div>

      {overview.supported && (
        <form onSubmit={(e) => void handleCreate(e)} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <input
            required
            maxLength={80}
            placeholder="快照名称，例如 调整宽带前基线"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            className="u5-input"
            aria-label="快照名称"
          />
          <input
            maxLength={300}
            placeholder="备注说明（可选）"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="u5-input"
            aria-label="快照备注"
          />
          <Button type="submit" variant="secondary" disabled={creating || actions.busy || !label.trim()}>
            <Camera size={13} />
            <span>{creating ? "保存中…" : "保存当前快照"}</span>
          </Button>
        </form>
      )}

      {overview.snapshots.length === 0 ? (
        <div className="py-2 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
          暂无配置快照；每次变更前会自动创建，也可在上方手动保存。
        </div>
      ) : (
        <div className="divide-y divide-[var(--u5-hairline)] rounded-[var(--u5-r-panel)] border border-[var(--u5-hairline)] bg-[var(--u5-surface)]">
          {overview.snapshots.map((snap) => {
            const expanded = expandedId === snap.id;
            const selected = domainsBySnap[snap.id] ?? snap.domains;
            return (
              <div key={snap.id} className="flex flex-col gap-2.5 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-[var(--u5-ink)]">{snap.label}</span>
                      <span className={`u5-badge ${snap.kind === "manual" ? "bg-[var(--u5-selected)] text-[var(--u5-blue)]" : "bg-[var(--u5-subtle)] text-[var(--u5-ink-3)]"}`}>
                        {snap.kind === "manual" ? "手动快照" : "变更前自动"}
                      </span>
                    </div>
                    <div className="u5-mono mt-0.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                      {formatTimeZh(snap.createdAt)} · {snap.actor} · WAN {snap.summary.wanProto} / LAN {snap.summary.lanIp} / 租约 {snap.summary.leaseCount} / 转发 {snap.summary.forwardCount} / 防火墙 {snap.summary.firewallRuleCount}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {overview.supported && (
                      <Button variant="secondary" onClick={() => setExpandedId(expanded ? null : snap.id)}>
                        <RotateCcw size={12} />
                        <span>{expanded ? "收起恢复" : "按域恢复"}</span>
                      </Button>
                    )}
                    <Button variant="ghost" disabled={actions.busy} onClick={() => handleDelete(snap)}>
                      <Trash2 size={12} />
                    </Button>
                  </div>
                </div>

                {expanded && overview.supported && (
                  <div className="flex flex-col gap-2.5 rounded-[var(--u5-r-sm)] bg-[var(--u5-subtle)]/60 p-3">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[length:var(--u5-fs-sm)]">
                      {SNAPSHOT_DOMAINS.map((domain) => (
                        <div
                          key={domain}
                          onClick={() => toggleDomain(snap.id, domain, snap.domains)}
                          className="flex cursor-pointer items-center gap-1.5"
                        >
                          <UniFiCheckbox
                            checked={selected.includes(domain)}
                            onChange={() => toggleDomain(snap.id, domain, snap.domains)}
                            ariaLabel={`恢复 ${DOMAIN_LABELS[domain]}`}
                          />
                          <span>{DOMAIN_LABELS[domain]}</span>
                        </div>
                      ))}
                    </div>
                    <div className="flex justify-end">
                      <Button
                        variant="danger"
                        disabled={actions.locked || actions.busy || selected.length === 0}
                        onClick={() => handleRestore(snap)}
                      >
                        <RotateCcw size={12} />
                        <span>恢复勾选的 {selected.length} 项配置</span>
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * 网关维护面板（重拨、DHCP 续约与安全重启；路由器硬件/负载摘要）。
 */
export function GatewayMaintenanceSection({
  overview,
  actions,
}: {
  overview: GatewayOverviewResponse;
  actions: GatewayPanelActions;
}) {
  const [iface, setIface] = useState(overview.wan?.section ?? overview.wanInterfaces[0] ?? "wan");
  const [mode, setMode] = useState<"reconnect" | "renew">("reconnect");
  const availableWans = overview.wanInterfaces.length > 0 ? overview.wanInterfaces : ["wan"];
  const effectiveIface = availableWans.includes(iface) ? iface : (overview.wan?.section ?? availableWans[0]);

  const handleReboot = () => {
    actions.onOpenConfirm({
      title: "安全重启 OpenWrt 路由器",
      description: "通过受限 ubus RPC (system.reboot) 重启主路由，重启前自动落审计日志。",
      defaultReason: "管理员手动重启 OpenWrt 主路由",
      confirmLabel: "确认重启主路由",
      danger: true,
      supportsRollbackTimeout: false,
      requirePhrase: "REBOOT",
      warnings: [
        "重启会中断全屋外网、局域网及管理连接约 30–90 秒",
        "存在未确认回滚事务时禁止重启",
      ],
      previewLines: [
        `设备：${overview.system?.hostname || "OpenWrt"} (${overview.system?.model || "—"})`,
        `运行时长：${formatUptimeZh(overview.system?.uptimeSeconds)}`,
      ],
      onExecute: async ({ reason }) => {
        const res = await postGatewayAction({
          action: "reboot",
          reason,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        await actions.onReload(undefined, true);
      },
    });
  };

  return (
    <section className="u5-m-card flex flex-col gap-4 p-4 lg:!rounded-none lg:!border-0 lg:!border-t lg:!border-[var(--u5-hairline)] lg:!bg-transparent lg:px-0 lg:pb-0 lg:pt-5 lg:!shadow-none">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="u5-sec-title">网关维护</h2>
        {overview.system && (
          <span className="u5-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
            负载 {overview.system.loadAverage.join(" / ") || "—"} · 可用内存 {formatBytesZh(overview.system.memoryAvailableBytes)} / {formatBytesZh(overview.system.memoryTotalBytes)}
          </span>
        )}
      </div>

      {overview.supported && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <UniFiSelect
              ariaLabel="选择 WAN 接口"
              value={effectiveIface}
              onChange={setIface}
              options={availableWans.map((name) => ({
                value: name,
                label: `WAN：${name}`,
              }))}
            />
            <CapsuleSeg
              value={mode}
              onChange={setMode}
              options={[
                { id: "reconnect", label: "重新拨号" },
                { id: "renew", label: "DHCP 续约" },
              ]}
            />
            <Button
              variant="secondary"
              disabled={actions.busy}
              onClick={() => actions.onQuickReconnect(effectiveIface, mode)}
            >
              <RefreshCw size={13} />
              <span>{mode === "renew" ? "执行续约" : "触发重拨"}</span>
            </Button>
          </div>

          <Button
            variant="danger"
            disabled={actions.busy || actions.locked}
            onClick={handleReboot}
          >
            <Power size={13} />
            <span>重启主路由</span>
          </Button>
        </div>
      )}
    </section>
  );
}

/**
 * 持久化操作审计日志面板（直接展示 /api/netdash/gateway 返回的真实操作记录）。
 */
export function GatewayAuditSection({ overview }: { overview: GatewayOverviewResponse }) {
  return (
    <section className="u5-m-card p-4 lg:!rounded-none lg:!border-0 lg:!border-t lg:!border-[var(--u5-hairline)] lg:!bg-transparent lg:px-0 lg:pb-0 lg:pt-5 lg:!shadow-none">
      <div className="mb-3 flex items-center justify-between">
        <span className="u5-sec-title">审计日志</span>
        <span className="u5-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
          近期 {overview.recentOperations.length} 条
        </span>
      </div>
      {overview.recentOperations.length === 0 ? (
        <div className="py-2 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">暂无网关操作审计记录</div>
      ) : (
        <div className="divide-y divide-[var(--u5-hairline)] border-t border-[var(--u5-hairline)]">
          {overview.recentOperations.map((item) => (
            <div key={item.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5 text-[length:var(--u5-fs-sm)]">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-[var(--u5-ink)]">{item.reason}</span>
                  <span className="u5-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">{item.operation}</span>
                </div>
                {(item.outcome || item.error) && (
                  <div className={`mt-0.5 text-[length:var(--u5-fs-xs)] ${item.error ? "text-[var(--u5-bad)]" : "text-[var(--u5-ink-3)]"}`}>
                    {item.error || item.outcome}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span
                  className={`u5-badge ${
                    item.status === "succeeded"
                      ? "bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]"
                      : item.status === "failed"
                        ? "bg-[var(--u5-bad-soft)] text-[var(--u5-bad)]"
                        : "bg-[var(--u5-warn-soft)] text-[var(--u5-warn)]"
                  }`}
                >
                  {item.status}
                </span>
                <span className="u5-mono text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                  {formatTimeZh(item.createdAt)} · {item.actor}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
