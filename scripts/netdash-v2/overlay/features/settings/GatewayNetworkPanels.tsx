import { useEffect, useMemo, useState, type FormEvent } from "react";
import { DeviceIcon } from "../../components/DeviceIcon";
import { Button, ToggleSwitch } from "../../components/ui/Primitives";
import {
  IconEye as Eye,
  IconEyeOff as EyeOff,
  IconPencil as Pencil,
  IconPlus as Plus,
  IconRefresh as RefreshCw,
  IconSearch as Search,
  IconTrash as Trash2,
} from "../../components/v5/KubaiIcons";
import { CapsuleSeg, OutlineSeg, UniFiSelect } from "../../components/v5/UniFiPrimitives";
import {
  computePoolRangeText,
  DHCPV6_LABELS,
  formatUptimeZh,
  parseLinesInput,
  parseListInput,
  parseOptionalInt,
  postGatewayAction,
  PROTO_LABELS,
} from "./gatewayApi";
import {
  DHCPV6_MODES,
  WAN_PROTOS,
  type Dhcpv6Mode,
  type GatewayConfirmSpec,
  type GatewayDhcpUpdateInput,
  type GatewayDynamicLease,
  type GatewayLanUpdateInput,
  type GatewayOverviewResponse,
  type GatewayStaticLease,
  type GatewayStaticLeaseInput,
  type GatewayWanUpdateInput,
  type WanProto,
} from "./gatewayTypes";

export interface GatewayPanelActions {
  locked: boolean;
  busy: boolean;
  compact: boolean;
  onSelectWan: (iface: string) => void;
  onReload: (wan?: string, quiet?: boolean) => Promise<void>;
  onOpenConfirm: (spec: GatewayConfirmSpec) => void;
  onNotice: (msg: { tone: "ok" | "err"; text: string }) => void;
  onQuickReconnect: (iface: string, mode: "reconnect" | "renew") => void;
}

/**
 * WAN 接入面板（保留原版外网宽带运行态样式，并扩展白名单 UCI 编辑表单）。
 */
export function GatewayWanSection({
  overview,
  actions,
}: {
  overview: GatewayOverviewResponse;
  actions: GatewayPanelActions;
}) {
  const wan = overview.wan;
  const [proto, setProto] = useState<WanProto>(wan?.proto ?? "dhcp");
  const [device, setDevice] = useState(wan?.device ?? "");
  const [peerdns, setPeerdns] = useState(wan?.peerdns ?? true);
  const [dnsText, setDnsText] = useState((wan?.dns ?? []).join(", "));
  const [mtuText, setMtuText] = useState(wan?.mtu != null ? String(wan.mtu) : "");
  const [metricText, setMetricText] = useState(wan?.metric != null ? String(wan.metric) : "");
  const [ipv6, setIpv6] = useState<"auto" | "1" | "0" | "">(wan?.ipv6 ?? "auto");
  const [disabled, setDisabled] = useState(wan?.disabled ?? false);
  const [ipaddr, setIpaddr] = useState(wan?.ipaddr ?? "");
  const [netmask, setNetmask] = useState(wan?.netmask || "255.255.255.0");
  const [gateway, setGateway] = useState(wan?.gateway ?? "");
  const [username, setUsername] = useState(wan?.username ?? "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [keepalive, setKeepalive] = useState(wan?.keepalive ?? "");
  const [hostname, setHostname] = useState(wan?.hostname ?? "");

  useEffect(() => {
    if (!wan) return;
    setProto(wan.proto);
    setDevice(wan.device);
    setPeerdns(wan.peerdns);
    setDnsText(wan.dns.join(", "));
    setMtuText(wan.mtu != null ? String(wan.mtu) : "");
    setMetricText(wan.metric != null ? String(wan.metric) : "");
    setIpv6(wan.ipv6);
    setDisabled(wan.disabled);
    setIpaddr(wan.ipaddr);
    setNetmask(wan.netmask || "255.255.255.0");
    setGateway(wan.gateway);
    setUsername(wan.username);
    setPassword("");
    setKeepalive(wan.keepalive);
    setHostname(wan.hostname);
  }, [wan, overview.sampledAt]);

  if (!wan) {
    return (
      <section className="u5-m-card p-4 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
        未在 OpenWrt 中检测到可用的 WAN 接口配置节。
      </section>
    );
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const mtu = parseOptionalInt(mtuText);
    const metric = parseOptionalInt(metricText);
    if (Number.isNaN(mtu) || Number.isNaN(metric)) {
      actions.onNotice({ tone: "err", text: "MTU 与跃点数 (Metric) 必须为整数或留空" });
      return;
    }
    const config: GatewayWanUpdateInput = {
      section: wan.section,
      proto,
      device: device.trim() || undefined,
      peerdns,
      dns: parseListInput(dnsText),
      mtu,
      metric,
      ipv6,
      disabled,
      ipaddr: proto === "static" ? ipaddr.trim() : undefined,
      netmask: proto === "static" ? netmask.trim() : undefined,
      gateway: proto === "static" ? gateway.trim() : undefined,
      username: proto === "pppoe" ? username.trim() : undefined,
      password: proto === "pppoe" && password.length > 0 ? password : undefined,
      keepalive: proto === "pppoe" ? keepalive.trim() : undefined,
      hostname: proto === "dhcp" ? hostname.trim() : undefined,
    };

    const warnings: string[] = [];
    if (config.disabled) warnings.push("将停用 WAN 接口，外网连接会立即中断");
    if (config.proto !== wan.proto) warnings.push(`接入协议将从 ${wan.proto} 切换为 ${config.proto}`);
    if (config.proto === "pppoe" && !wan.hasPassword && !config.password) {
      warnings.push("路由器未检测到原 PPPoE 密码，且本次未输入新密码，可能导致拨号失败");
    }

    actions.onOpenConfirm({
      title: `应用 WAN (${wan.section}) 配置`,
      description: "自动生成变更前快照并以 OpenWrt 超时回滚保护暂态应用，核验连通后请点击顶部「确认保留变更」。",
      defaultReason: `更新 WAN (${wan.section}) 为 ${PROTO_LABELS[proto]}`,
      confirmLabel: "应用并开启回滚保护",
      danger: config.disabled || config.proto !== wan.proto,
      supportsRollbackTimeout: true,
      warnings,
      previewLines: [
        `接口：${wan.section} · 协议：${PROTO_LABELS[proto]}`,
        proto === "static" ? `静态 IP：${config.ipaddr || "—"} / ${config.netmask || "—"} · 网关：${config.gateway || "—"}` : "",
        proto === "pppoe" ? `宽带账号：${config.username || "—"} · 密码：${config.password ? "将更新（脱敏）" : "保持原密码不变"}` : "",
        `上游 DNS：${config.peerdns ? "开启" : "关闭"} · 自定义 DNS：${config.dns.join(", ") || "—"}`,
      ].filter(Boolean),
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "update-wan",
          config,
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        await actions.onReload(wan.section, true);
      },
    });
  };

  return (
    <div className="flex max-w-[920px] flex-col gap-5">
      <section className="u5-m-card flex flex-col gap-4 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="u5-sec-title">外网宽带</span>
            <span
              className={`u5-badge ${
                wan.runtime?.up
                  ? "bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]"
                  : "bg-[var(--u5-bad-soft)] text-[var(--u5-bad)]"
              }`}
            >
              {wan.runtime?.up ? "已连接" : "未连接"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {overview.wanInterfaces.length > 1 && (
              <UniFiSelect
                ariaLabel="选择 WAN 接口"
                value={wan.section}
                onChange={actions.onSelectWan}
                options={overview.wanInterfaces.map((iface) => ({ value: iface, label: `接口：${iface}` }))}
              />
            )}
            <Button
              variant="secondary"
              disabled={actions.busy}
              onClick={() => actions.onQuickReconnect(wan.section, "reconnect")}
            >
              <RefreshCw size={13} />
              <span>WAN 重拨</span>
            </Button>
            {wan.proto === "dhcp" && (
              <Button
                variant="secondary"
                disabled={actions.busy}
                onClick={() => actions.onQuickReconnect(wan.section, "renew")}
              >
                <span>DHCP 续约</span>
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-x-8 gap-y-2.5 py-1 text-[length:var(--u5-fs-sm)] sm:grid-cols-2">
          <div className="flex justify-between gap-3">
            <span className="shrink-0 text-[var(--u5-ink-3)]">接口 / 协议</span>
            <span className="u5-mono font-medium text-[var(--u5-ink)]">
              {wan.section} · {wan.runtime?.proto || wan.rawProto}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="shrink-0 text-[var(--u5-ink-3)]">IPv4 地址</span>
            <span className="u5-mono truncate font-medium text-[var(--u5-ink)]">
              {wan.runtime?.ipv4Addresses.map((a) => `${a.address}/${a.mask}`).join(", ") || "—"}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="shrink-0 text-[var(--u5-ink-3)]">默认网关</span>
            <span className="u5-mono font-medium text-[var(--u5-ink)]">{wan.runtime?.gateway || wan.gateway || "—"}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="shrink-0 text-[var(--u5-ink-3)]">在线时长</span>
            <span className="font-medium text-[var(--u5-ink)]">{formatUptimeZh(wan.runtime?.uptime)}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="shrink-0 text-[var(--u5-ink-3)]">当前 DNS</span>
            <span className="u5-mono truncate text-[var(--u5-ink)]">
              {wan.runtime?.dnsServers.join(", ") || wan.dns.join(", ") || "—"}
            </span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="shrink-0 text-[var(--u5-ink-3)]">物理 / L3 设备</span>
            <span className="u5-mono text-[var(--u5-ink)]">{wan.runtime?.l3Device || wan.device || "—"}</span>
          </div>
          {wan.runtime && wan.runtime.ipv6Addresses.length > 0 && (
            <div className="flex flex-col justify-between gap-1 [overflow-wrap:anywhere] sm:col-span-2 sm:flex-row">
              <span className="shrink-0 text-[var(--u5-ink-3)]">IPv6 地址</span>
              <span className="u5-mono text-[var(--u5-ink)]">
                {wan.runtime.ipv6Addresses.map((a) => `${a.address}/${a.mask}`).join(", ")}
              </span>
            </div>
          )}
        </div>
      </section>

      <section className="u5-m-card flex flex-col gap-4 p-4 lg:!rounded-none lg:!border-0 lg:!border-t lg:!border-[var(--u5-hairline)] lg:!bg-transparent lg:px-0 lg:pb-0 lg:pt-5 lg:!shadow-none">
        <div>
          <h2 className="u5-sec-title">WAN 配置（network.{wan.section}）</h2>
          <p className="mt-0.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
            严格白名单校验；PPPoE 密码绝不回传明文，留空则保持路由器原密码不变。
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <span className="text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink-2)]">接入协议</span>
            {actions.compact ? (
              <OutlineSeg
                ariaLabel="WAN 接入协议"
                value={proto}
                onChange={setProto}
                options={WAN_PROTOS.map((p) => ({ id: p, label: PROTO_LABELS[p] }))}
              />
            ) : (
              <CapsuleSeg
                value={proto}
                onChange={setProto}
                options={WAN_PROTOS.map((p) => ({ id: p, label: PROTO_LABELS[p] }))}
              />
            )}
          </div>

          {proto === "pppoe" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-wan-user" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">宽带账号 *</label>
                <input
                  id="u5-wan-user"
                  required
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="u5-input u5-mono"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-wan-pass" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
                  宽带密码（{wan.hasPassword ? "已配置，留空不修改" : "当前未配置"}）
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    id="u5-wan-pass"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder={wan.hasPassword ? "留空保持原密码" : "输入新 PPPoE 密码"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="u5-input flex-1"
                  />
                  <Button
                    variant="secondary"
                    aria-label={showPassword ? "隐藏密码" : "显示密码"}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </Button>
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-wan-ka" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">Keepalive（可选）</label>
                <input
                  id="u5-wan-ka"
                  placeholder="例如 3 5（连续失败次数 间隔秒）"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={keepalive}
                  onChange={(e) => setKeepalive(e.target.value)}
                  className="u5-input u5-mono"
                />
              </div>
            </div>
          )}

          {proto === "static" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-wan-ip" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">IPv4 地址 *</label>
                <input id="u5-wan-ip" required value={ipaddr} onChange={(e) => setIpaddr(e.target.value)} className="u5-input u5-mono" />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-wan-mask" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">子网掩码 *</label>
                <input id="u5-wan-mask" required value={netmask} onChange={(e) => setNetmask(e.target.value)} className="u5-input u5-mono" />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-wan-gw" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">默认网关 *</label>
                <input id="u5-wan-gw" required value={gateway} onChange={(e) => setGateway(e.target.value)} className="u5-input u5-mono" />
              </div>
            </div>
          )}

          {proto === "dhcp" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-wan-host" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">DHCP 上报主机名（可选）</label>
                <input
                  id="u5-wan-host"
                  placeholder="留空使用路由器默认主机名"
                  value={hostname}
                  onChange={(e) => setHostname(e.target.value)}
                  className="u5-input u5-mono"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="u5-wan-dev" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">物理设备（留空保留原值）</label>
              <input id="u5-wan-dev" value={device} onChange={(e) => setDevice(e.target.value)} className="u5-input u5-mono" />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="u5-wan-mtu" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">MTU（576–9000）</label>
              <input id="u5-wan-mtu" inputMode="numeric" placeholder="1492 或 1500" value={mtuText} onChange={(e) => setMtuText(e.target.value)} className="u5-input u5-mono" />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="u5-wan-metric" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">跃点数 Metric</label>
              <input id="u5-wan-metric" inputMode="numeric" placeholder="0–9999" value={metricText} onChange={(e) => setMetricText(e.target.value)} className="u5-input u5-mono" />
            </div>
            <div className="flex flex-col gap-1 sm:col-span-2">
              <label htmlFor="u5-wan-dns" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">自定义 DNS（逗号或空格分隔，最多 4 个）</label>
              <input id="u5-wan-dns" placeholder="223.5.5.5, 119.29.29.29" value={dnsText} onChange={(e) => setDnsText(e.target.value)} className="u5-input u5-mono" />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">IPv6 模式</span>
              <UniFiSelect
                ariaLabel="WAN IPv6 模式"
                className="w-full"
                value={ipv6}
                onChange={(v) => setIpv6(v as "auto" | "1" | "0" | "")}
                options={[
                  { value: "auto", label: "auto（自动）" },
                  { value: "1", label: "1（启用）" },
                  { value: "0", label: "0（关闭）" },
                  { value: "", label: "默认（不写入）" },
                ]}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 pt-1 text-[length:var(--u5-fs-sm)]">
            <div className="flex items-center gap-2.5">
              <ToggleSwitch checked={peerdns} onChange={() => setPeerdns((v) => !v)} ariaLabel="使用上游通告 DNS" />
              <span className="text-[var(--u5-ink)]">使用上游通告 DNS（peerdns）</span>
            </div>
            <div className="flex items-center gap-2.5">
              <ToggleSwitch checked={disabled} onChange={() => setDisabled((v) => !v)} ariaLabel="停用 WAN 接口" />
              <span className={disabled ? "font-medium text-[var(--u5-bad)]" : "text-[var(--u5-ink)]"}>停用该 WAN 接口</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--u5-hairline)] pt-3">
            <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">提交前自动生成快照，应用后自动开启超时回滚保护</span>
            <Button type="submit" variant="primary" disabled={actions.locked || actions.busy}>
              校验并应用 WAN 配置
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}

/**
 * 局域网、DHCP 地址池与静态/动态租约面板（合并原版 LAN 与 DHCP 台账，保留原版视觉）。
 */
export function GatewayLanDhcpSection({
  overview,
  actions,
}: {
  overview: GatewayOverviewResponse;
  actions: GatewayPanelActions;
}) {
  const [subTab, setSubTab] = useState<"lan" | "dhcp" | "leases">("lan");

  // LAN 表单状态
  const lan = overview.lan;
  const [lanIp, setLanIp] = useState(lan?.ipaddr ?? "");
  const [lanMask, setLanMask] = useState(lan?.netmask || "255.255.255.0");
  const [lanGw, setLanGw] = useState(lan?.gateway ?? "");
  const [lanDns, setLanDns] = useState((lan?.dns ?? []).join(", "));
  const [lanMtu, setLanMtu] = useState(lan?.mtu != null ? String(lan.mtu) : "");
  const [lanIp6Assign, setLanIp6Assign] = useState(lan?.ip6assign != null ? String(lan.ip6assign) : "");
  const [lanDelegate, setLanDelegate] = useState(lan?.delegate ?? true);

  // DHCP 表单状态
  const dhcp = overview.dhcp;
  const [dhcpIgnore, setDhcpIgnore] = useState(dhcp?.ignore ?? false);
  const [dhcpStart, setDhcpStart] = useState(String(dhcp?.start ?? 100));
  const [dhcpLimit, setDhcpLimit] = useState(String(dhcp?.limit ?? 150));
  const [dhcpLease, setDhcpLease] = useState(dhcp?.leasetime || "12h");
  const [dhcpForce, setDhcpForce] = useState(dhcp?.force ?? false);
  const [dhcpDynamic, setDhcpDynamic] = useState(dhcp?.dynamicdhcp ?? true);
  const [dhcpV6, setDhcpV6] = useState<Dhcpv6Mode>(dhcp?.dhcpv6 ?? "server");
  const [dhcpRa, setDhcpRa] = useState<Dhcpv6Mode>(dhcp?.ra ?? "server");
  const [dhcpSlaac, setDhcpSlaac] = useState(dhcp?.raSlaac ?? true);
  const [dhcpOptions, setDhcpOptions] = useState((dhcp?.dhcpOptions ?? []).join("\n"));
  const [dhcpDomain, setDhcpDomain] = useState(dhcp?.localDomain ?? "");

  // 静态租约状态
  const [leaseQuery, setLeaseQuery] = useState("");
  const [openLeaseForm, setOpenLeaseForm] = useState(false);
  const [leaseEditId, setLeaseEditId] = useState("");
  const [leaseName, setLeaseName] = useState("");
  const [leaseMac, setLeaseMac] = useState("");
  const [leaseIp, setLeaseIp] = useState("");
  const [leaseTime, setLeaseTime] = useState("");
  const [leaseDns, setLeaseDns] = useState(true);

  useEffect(() => {
    if (lan) {
      setLanIp(lan.ipaddr);
      setLanMask(lan.netmask || "255.255.255.0");
      setLanGw(lan.gateway);
      setLanDns(lan.dns.join(", "));
      setLanMtu(lan.mtu != null ? String(lan.mtu) : "");
      setLanIp6Assign(lan.ip6assign != null ? String(lan.ip6assign) : "");
      setLanDelegate(lan.delegate);
    }
    if (dhcp) {
      setDhcpIgnore(dhcp.ignore);
      setDhcpStart(String(dhcp.start));
      setDhcpLimit(String(dhcp.limit));
      setDhcpLease(dhcp.leasetime || "12h");
      setDhcpForce(dhcp.force);
      setDhcpDynamic(dhcp.dynamicdhcp);
      setDhcpV6(dhcp.dhcpv6);
      setDhcpRa(dhcp.ra);
      setDhcpSlaac(dhcp.raSlaac);
      setDhcpOptions(dhcp.dhcpOptions.join("\n"));
      setDhcpDomain(dhcp.localDomain);
    }
  }, [lan, dhcp, overview.sampledAt]);

  const poolPreview = lan
    ? computePoolRangeText(lan.ipaddr, lan.netmask, Number(dhcpStart), Number(dhcpLimit))
    : "—";

  const filteredLeases = useMemo(() => {
    const q = leaseQuery.trim().toLowerCase();
    return overview.leases.filter(
      (item) => !q || [item.name, item.mac, item.ip, item.leasetime].join(" ").toLowerCase().includes(q),
    );
  }, [overview.leases, leaseQuery]);

  const handleLanSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!lan) return;
    const mtu = parseOptionalInt(lanMtu);
    const ip6assign = parseOptionalInt(lanIp6Assign);
    if (Number.isNaN(mtu) || Number.isNaN(ip6assign)) {
      actions.onNotice({ tone: "err", text: "MTU 与 IPv6 前缀长度必须是整数或留空" });
      return;
    }
    const config: GatewayLanUpdateInput = {
      ipaddr: lanIp.trim(),
      netmask: lanMask.trim(),
      gateway: lanGw.trim() || undefined,
      dns: parseListInput(lanDns),
      mtu,
      ip6assign,
      delegate: lanDelegate,
    };
    const changed = config.ipaddr !== lan.ipaddr || config.netmask !== lan.netmask;
    actions.onOpenConfirm({
      title: "应用 LAN 内网配置",
      description: "自动创建变更前快照并启用 OpenWrt 超时回滚保护。",
      defaultReason: `更新 LAN 内网配置 (${config.ipaddr})`,
      confirmLabel: "应用并开启回滚保护",
      danger: changed,
      supportsRollbackTimeout: true,
      requireAcknowledgeText: changed
        ? "我已确认修改 LAN IP/掩码可能导致当前管理连接中断，并依赖超时自动回滚恢复"
        : undefined,
      warnings: changed
        ? [`LAN 地址将从 ${lan.ipaddr}/${lan.netmask} 改为 ${config.ipaddr}/${config.netmask}，若新地址不可达将在超时后自动回滚`]
        : [],
      previewLines: [
        `IPv4：${lan.ipaddr} → ${config.ipaddr}`,
        `子网掩码：${lan.netmask} → ${config.netmask}`,
        `网关：${config.gateway || "无"} · DNS：${config.dns.join(", ") || "无"}`,
      ],
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "update-lan",
          config,
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        await actions.onReload(undefined, true);
      },
    });
  };

  const handleDhcpSubmit = (e: FormEvent) => {
    e.preventDefault();
    const start = Number(dhcpStart);
    const limit = Number(dhcpLimit);
    if (!Number.isInteger(start) || !Number.isInteger(limit)) {
      actions.onNotice({ tone: "err", text: "起始偏移与最大分配数必须为整数" });
      return;
    }
    const config: GatewayDhcpUpdateInput = {
      ignore: dhcpIgnore,
      start,
      limit,
      leasetime: dhcpLease.trim(),
      force: dhcpForce,
      dynamicdhcp: dhcpDynamic,
      dhcpv6: dhcpV6,
      ra: dhcpRa,
      raSlaac: dhcpSlaac,
      dhcpOptions: parseLinesInput(dhcpOptions),
      localDomain: dhcpDomain.trim(),
    };
    actions.onOpenConfirm({
      title: "应用 LAN DHCP 地址池配置",
      description: "变更会重载 dnsmasq，并开启超时自动回滚保护。",
      defaultReason: dhcpIgnore ? "停用 LAN DHCP 服务" : `调整 DHCP 地址池 (start=${start}, limit=${limit})`,
      confirmLabel: "应用并开启回滚保护",
      danger: dhcpIgnore,
      supportsRollbackTimeout: true,
      warnings: dhcpIgnore ? ["停用 LAN DHCP 后，局域网设备将无法自动获取新 IPv4 租约"] : [],
      previewLines: [
        `状态：${dhcpIgnore ? "已停用" : "启用"} · 租期：${config.leasetime}`,
        `地址池：start=${start}, limit=${limit} · 域名后缀：${config.localDomain || "—"}`,
        `DHCPv6：${DHCPV6_LABELS[dhcpV6]} · RA：${DHCPV6_LABELS[dhcpRa]}`,
      ],
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "update-dhcp",
          config,
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        await actions.onReload(undefined, true);
      },
    });
  };

  const resetLeaseForm = () => {
    setLeaseEditId("");
    setLeaseName("");
    setLeaseMac("");
    setLeaseIp("");
    setLeaseTime("");
    setLeaseDns(true);
    setOpenLeaseForm(false);
  };

  const startEditLease = (item: GatewayStaticLease) => {
    setLeaseEditId(item.id);
    setLeaseName(item.name);
    setLeaseMac(item.mac);
    setLeaseIp(item.ip);
    setLeaseTime(item.leasetime);
    setLeaseDns(item.dns);
    setOpenLeaseForm(true);
  };

  const adoptDynamicLease = (item: GatewayDynamicLease) => {
    setLeaseEditId("");
    setLeaseName(item.hostname || `host-${item.ip.split(".").at(-1) || "lan"}`);
    setLeaseMac(item.mac);
    setLeaseIp(item.ip);
    setLeaseTime("");
    setLeaseDns(true);
    setOpenLeaseForm(true);
    actions.onNotice({ tone: "ok", text: `已将动态租约 ${item.ip} (${item.mac}) 填入静态租约表单` });
  };

  const handleLeaseSubmit = (e: FormEvent) => {
    e.preventDefault();
    const lease: GatewayStaticLeaseInput = {
      id: leaseEditId || undefined,
      name: leaseName.trim(),
      mac: leaseMac.trim(),
      ip: leaseIp.trim(),
      leasetime: leaseTime.trim() || undefined,
      dns: leaseDns,
    };
    actions.onOpenConfirm({
      title: leaseEditId ? `更新静态租约「${lease.name}」` : `新增静态租约「${lease.name}」`,
      description: "将写入 OpenWrt dhcp.@host 并重载 dnsmasq，启用快照与超时回滚保护。",
      defaultReason: leaseEditId ? `更新静态租约 ${lease.name} → ${lease.ip}` : `新增静态租约 ${lease.name} → ${lease.ip}`,
      confirmLabel: "应用并开启回滚保护",
      danger: false,
      supportsRollbackTimeout: true,
      warnings: [],
      previewLines: [`${lease.name} · ${lease.mac.toUpperCase()} → ${lease.ip}`],
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "upsert-lease",
          lease,
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        resetLeaseForm();
        await actions.onReload(undefined, true);
      },
    });
  };

  const handleDeleteLease = (item: GatewayStaticLease) => {
    actions.onOpenConfirm({
      title: `删除静态租约「${item.name || item.ip}」`,
      description: "删除后该设备下次续约将按动态地址池分配，支持超时回滚保护。",
      defaultReason: `删除静态租约 ${item.name || item.ip} (${item.mac})`,
      confirmLabel: "确认删除并应用",
      danger: true,
      supportsRollbackTimeout: true,
      warnings: [],
      previewLines: [`${item.name || "未命名"} · ${item.mac} → ${item.ip}`],
      onExecute: async ({ reason, timeoutSec }) => {
        const res = await postGatewayAction({
          action: "delete-lease",
          id: item.id,
          reason,
          timeoutSec,
          confirm: "CONFIRM",
        });
        actions.onNotice({ tone: "ok", text: res.message });
        if (leaseEditId === item.id) resetLeaseForm();
        await actions.onReload(undefined, true);
      },
    });
  };

  const subOptions = [
    { id: "lan" as const, label: "LAN 内网" },
    { id: "dhcp" as const, label: "DHCP 地址池" },
    { id: "leases" as const, label: `静态租约 (${overview.leases.length})` },
  ];

  return (
    <div className="flex max-w-[920px] flex-col gap-5">
      <div>
        {actions.compact ? (
          <OutlineSeg ariaLabel="局域网与 DHCP 分区" value={subTab} onChange={setSubTab} options={subOptions} />
        ) : (
          <CapsuleSeg value={subTab} onChange={setSubTab} options={subOptions} />
        )}
      </div>

      {subTab === "lan" && lan && (
        <>
          <section className="u5-m-card flex flex-col gap-4 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="u5-sec-title">LAN 接口状态</span>
              <span className={`u5-badge ${lan.runtime?.up ? "bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]" : "bg-[var(--u5-warn-soft)] text-[var(--u5-warn)]"}`}>
                {lan.runtime?.up ? "运行中" : "未就绪"}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-x-8 gap-y-2.5 py-1 text-[length:var(--u5-fs-sm)] sm:grid-cols-2">
              <div className="flex justify-between gap-3">
                <span className="text-[var(--u5-ink-3)]">网桥 / 设备</span>
                <span className="u5-mono font-medium text-[var(--u5-ink)]">{lan.runtime?.l3Device || lan.device || "br-lan"}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[var(--u5-ink-3)]">当前 IPv4</span>
                <span className="u5-mono font-medium text-[var(--u5-ink)]">
                  {lan.runtime?.ipv4Addresses.map((a) => `${a.address}/${a.mask}`).join(", ") || lan.ipaddr}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[var(--u5-ink-3)]">当前 IPv6</span>
                <span className="u5-mono truncate text-[var(--u5-ink)]">
                  {lan.runtime?.ipv6Addresses.map((a) => `${a.address}/${a.mask}`).join(", ") || "—"}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[var(--u5-ink-3)]">运行时长</span>
                <span className="text-[var(--u5-ink)]">{formatUptimeZh(lan.runtime?.uptime)}</span>
              </div>
            </div>
          </section>

          <section className="u5-m-card flex flex-col gap-4 p-4 lg:!rounded-none lg:!border-0 lg:!border-t lg:!border-[var(--u5-hairline)] lg:!bg-transparent lg:px-0 lg:pb-0 lg:pt-5 lg:!shadow-none">
            <div>
              <h2 className="u5-sec-title">LAN 配置（network.lan）</h2>
              <p className="mt-0.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                仅允许私网 IPv4（10.x / 172.16–31.x / 192.168.x）；更改地址或掩码将强制二次确认并受自动回滚保护。
              </p>
            </div>
            <form onSubmit={handleLanSubmit} className="flex flex-col gap-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="u5-lan-ip" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">LAN IPv4 地址 *</label>
                  <input id="u5-lan-ip" required value={lanIp} onChange={(e) => setLanIp(e.target.value)} className="u5-input u5-mono" />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="u5-lan-mask" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">子网掩码 *</label>
                  <input id="u5-lan-mask" required value={lanMask} onChange={(e) => setLanMask(e.target.value)} className="u5-input u5-mono" />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="u5-lan-gw" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">旁路由网关（主路由留空）</label>
                  <input id="u5-lan-gw" value={lanGw} onChange={(e) => setLanGw(e.target.value)} className="u5-input u5-mono" />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="u5-lan-dns" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">自定义 DNS（逗号或空格分隔）</label>
                  <input id="u5-lan-dns" value={lanDns} onChange={(e) => setLanDns(e.target.value)} className="u5-input u5-mono" />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="u5-lan-mtu" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">MTU（576–9000）</label>
                  <input id="u5-lan-mtu" inputMode="numeric" value={lanMtu} onChange={(e) => setLanMtu(e.target.value)} className="u5-input u5-mono" />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="u5-lan-ip6" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">IPv6 前缀分配长度（0 或 48–64）</label>
                  <input id="u5-lan-ip6" inputMode="numeric" placeholder="60 或 64" value={lanIp6Assign} onChange={(e) => setLanIp6Assign(e.target.value)} className="u5-input u5-mono" />
                </div>
              </div>
              <div className="flex items-center gap-2.5 text-[length:var(--u5-fs-sm)]">
                <ToggleSwitch checked={lanDelegate} onChange={() => setLanDelegate((v) => !v)} ariaLabel="允许 IPv6 前缀委派" />
                <span className="text-[var(--u5-ink)]">允许 IPv6 前缀委派（delegate）</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--u5-hairline)] pt-3">
                <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">变更前自动快照 + 超时自动回滚保护</span>
                <Button type="submit" variant="primary" disabled={actions.locked || actions.busy}>
                  校验并应用 LAN 配置
                </Button>
              </div>
            </form>
          </section>
        </>
      )}

      {subTab === "dhcp" && dhcp && (
        <section className="u5-m-card flex flex-col gap-4 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="u5-sec-title">DHCP 地址池（dhcp.{dhcp.section}）</h2>
              <p className="mt-0.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                仅开放白名单 DHCP 选项（3=默认网关 / 6=DNS 服务器），实时核对 LAN 子网边界。
              </p>
            </div>
            <span className={`u5-badge ${dhcpIgnore ? "bg-[var(--u5-warn-soft)] text-[var(--u5-warn)]" : "bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]"}`}>
              {dhcpIgnore ? "已停用" : "运行中"}
            </span>
          </div>

          <div className="rounded-[var(--u5-r-panel)] border border-[var(--u5-hairline)] bg-[var(--u5-subtle)]/50 px-3.5 py-2.5">
            <div className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">预计动态分配范围</div>
            <div className="u5-mono mt-0.5 text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink)]">
              {dhcpIgnore ? "已停用 IPv4 动态地址分配" : poolPreview}
            </div>
          </div>

          <form onSubmit={handleDhcpSubmit} className="flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center gap-6 text-[length:var(--u5-fs-sm)]">
              <div className="flex items-center gap-2.5">
                <ToggleSwitch checked={!dhcpIgnore} onChange={() => setDhcpIgnore((v) => !v)} ariaLabel="启用 LAN DHCPv4" />
                <span className="text-[var(--u5-ink)]">启用 LAN DHCPv4 服务器</span>
              </div>
              <div className="flex items-center gap-2.5">
                <ToggleSwitch checked={dhcpDynamic} onChange={() => setDhcpDynamic((v) => !v)} ariaLabel="允许动态分配" />
                <span className="text-[var(--u5-ink)]">允许动态分配</span>
              </div>
              <div className="flex items-center gap-2.5">
                <ToggleSwitch checked={dhcpForce} onChange={() => setDhcpForce((v) => !v)} ariaLabel="强制启用 DHCP" />
                <span className="text-[var(--u5-ink)]">强制启用（force）</span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-dhcp-start" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">起始偏移 (start) *</label>
                <input id="u5-dhcp-start" required inputMode="numeric" value={dhcpStart} onChange={(e) => setDhcpStart(e.target.value)} className="u5-input u5-mono" />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-dhcp-limit" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">最大分配数 (limit) *</label>
                <input id="u5-dhcp-limit" required inputMode="numeric" value={dhcpLimit} onChange={(e) => setDhcpLimit(e.target.value)} className="u5-input u5-mono" />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-dhcp-lease" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">默认租期 (leasetime) *</label>
                <input id="u5-dhcp-lease" required placeholder="12h / 24h / 1d" value={dhcpLease} onChange={(e) => setDhcpLease(e.target.value)} className="u5-input u5-mono" />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">DHCPv6 服务</span>
                <UniFiSelect
                  ariaLabel="DHCPv6 服务"
                  className="w-full"
                  value={dhcpV6}
                  onChange={setDhcpV6}
                  options={DHCPV6_MODES.map((m) => ({ value: m, label: DHCPV6_LABELS[m] }))}
                />
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">路由通告 (RA)</span>
                <UniFiSelect
                  ariaLabel="路由通告 RA"
                  className="w-full"
                  value={dhcpRa}
                  onChange={setDhcpRa}
                  options={DHCPV6_MODES.map((m) => ({ value: m, label: DHCPV6_LABELS[m] }))}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="u5-dhcp-domain" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">本地域名后缀 (dnsmasq)</label>
                <input id="u5-dhcp-domain" placeholder="lan" value={dhcpDomain} onChange={(e) => setDhcpDomain(e.target.value)} className="u5-input u5-mono" />
              </div>
            </div>

            <div className="flex items-center gap-2.5 text-[length:var(--u5-fs-sm)]">
              <ToggleSwitch checked={dhcpSlaac} onChange={() => setDhcpSlaac((v) => !v)} ariaLabel="启用 IPv6 SLAAC 通告" />
              <span className="text-[var(--u5-ink)]">启用 IPv6 SLAAC 通告（ra_slaac）</span>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="u5-dhcp-opt" className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
                白名单 DHCP 选项（每行一条，仅支持 3,&lt;网关IP&gt; 或 6,&lt;DNS IP&gt;）
              </label>
              <textarea
                id="u5-dhcp-opt"
                rows={3}
                placeholder={"6,192.0.2.1\n3,192.0.2.1"}
                value={dhcpOptions}
                onChange={(e) => setDhcpOptions(e.target.value)}
                className="u5-input u5-mono !h-auto py-2"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--u5-hairline)] pt-3">
              <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">重载 dnsmasq，超时未确认自动回滚</span>
              <Button type="submit" variant="primary" disabled={actions.locked || actions.busy}>
                校验并应用 DHCP 配置
              </Button>
            </div>
          </form>
        </section>
      )}

      {subTab === "leases" && (
        <div className="flex flex-col gap-5">
          <section className="ui-panel overflow-hidden">
            <div className="ui-hairline-b flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="flex items-center gap-2">
                <h3 className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">静态租约</h3>
                <span className="u5-mono text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{overview.leases.length} 条</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="u5-search !h-[30px] !w-[180px] sm:!w-[210px]">
                  <Search size={13} className="shrink-0 text-[var(--u5-ink-3)]" />
                  <input
                    value={leaseQuery}
                    onChange={(e) => setLeaseQuery(e.target.value)}
                    placeholder="搜索主机名 / MAC / IP"
                    aria-label="筛选静态租约"
                  />
                </div>
                <Button
                  variant="secondary"
                  disabled={actions.locked || actions.busy}
                  onClick={() => {
                    if (openLeaseForm) resetLeaseForm();
                    else setOpenLeaseForm(true);
                  }}
                >
                  <Plus size={12} />
                  <span>{openLeaseForm ? "收起" : "新增"}</span>
                </Button>
              </div>
            </div>

            {openLeaseForm && (
              <form onSubmit={handleLeaseSubmit} className="ui-hairline-b space-y-3 bg-[var(--u5-subtle)]/40 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-[length:var(--u5-fs-sm)] font-semibold text-[var(--u5-ink)]">
                    {leaseEditId ? "编辑静态租约" : "新增静态租约"}
                  </span>
                  {leaseEditId && (
                    <Button variant="ghost" onClick={resetLeaseForm}>取消编辑</Button>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label htmlFor="u5-lease-name" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">主机名 *</label>
                    <input id="u5-lease-name" required placeholder="例如 nas-main" value={leaseName} onChange={(e) => setLeaseName(e.target.value)} className="u5-input" />
                  </div>
                  <div>
                    <label htmlFor="u5-lease-mac" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">MAC 地址 *</label>
                    <input id="u5-lease-mac" required placeholder="AA:BB:CC:DD:EE:FF" value={leaseMac} onChange={(e) => setLeaseMac(e.target.value)} className="u5-input u5-mono" />
                  </div>
                  <div>
                    <label htmlFor="u5-lease-ip" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">固定 IPv4 *</label>
                    <input id="u5-lease-ip" required placeholder="192.0.2.50" value={leaseIp} onChange={(e) => setLeaseIp(e.target.value)} className="u5-input u5-mono" />
                  </div>
                  <div>
                    <label htmlFor="u5-lease-time" className="mb-1 block text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">独立租期（留空用默认）</label>
                    <input id="u5-lease-time" placeholder="24h 或 infinite" value={leaseTime} onChange={(e) => setLeaseTime(e.target.value)} className="u5-input u5-mono" />
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-2 text-[length:var(--u5-fs-sm)]">
                    <ToggleSwitch checked={leaseDns} onChange={() => setLeaseDns((v) => !v)} ariaLabel="注册本地 DNS" />
                    <span className="text-[var(--u5-ink)]">注册本地 DNS 解析</span>
                  </div>
                  <Button type="submit" variant="primary" disabled={actions.locked || actions.busy}>
                    {leaseEditId ? "保存修改" : "保存并应用"}
                  </Button>
                </div>
              </form>
            )}

            {filteredLeases.length === 0 ? (
              <div className="px-4 py-6 text-center text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
                {overview.leases.length ? "没有匹配的静态租约" : "路由器暂未配置静态租约"}
              </div>
            ) : (
              <div className="divide-y divide-[var(--u5-hairline)]">
                {filteredLeases.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[length:var(--u5-fs-sm)]">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <DeviceIcon mac={item.mac} ip={item.ip} name={item.name} size={24} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium text-[var(--u5-ink)]">{item.name || "未命名"}</span>
                          {item.dns && <span className="u5-badge bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]">DNS</span>}
                          {item.leasetime && <span className="u5-badge bg-[var(--u5-subtle)] text-[var(--u5-ink-3)]">{item.leasetime}</span>}
                        </div>
                        <div className="u5-mono mt-0.5 flex flex-wrap gap-x-2.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                          <span className="text-[var(--u5-ink-2)]">{item.ip || "—"}</span>
                          <span>{item.macs.join(", ") || "—"}</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button variant="ghost" disabled={actions.locked || actions.busy} onClick={() => startEditLease(item)}>
                        <Pencil size={12} />
                        <span>编辑</span>
                      </Button>
                      <Button variant="ghost" disabled={actions.locked || actions.busy} onClick={() => handleDeleteLease(item)}>
                        <Trash2 size={12} />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="ui-panel overflow-hidden">
            <div className="ui-hairline-b flex items-center justify-between gap-2 px-4 py-3">
              <div className="flex items-center gap-2">
                <h3 className="text-[length:var(--u5-fs-md)] font-semibold text-[var(--u5-ink)]">实时动态 DHCP 租约</h3>
                <span className="u5-mono text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">{overview.dynamicLeases.length} 台</span>
              </div>
              <span className="text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">点击「转为静态」自动填入表单</span>
            </div>
            {overview.dynamicLeases.length === 0 ? (
              <div className="px-4 py-5 text-center text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">暂无活跃动态 DHCP 租约</div>
            ) : (
              <div className="divide-y divide-[var(--u5-hairline)]">
                {overview.dynamicLeases.map((item) => {
                  const isBound = overview.leases.some((l) => l.macs.includes(item.mac) || l.ip === item.ip);
                  return (
                    <div key={`${item.mac}-${item.ip}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[length:var(--u5-fs-sm)]">
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <DeviceIcon mac={item.mac} ip={item.ip} name={item.hostname} size={22} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-[var(--u5-ink)]">{item.hostname || "未知主机"}</div>
                          <div className="u5-mono flex flex-wrap gap-x-2.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                            <span className="text-[var(--u5-ink-2)]">{item.ip}</span>
                            <span>{item.mac}</span>
                            <span>剩余 {formatUptimeZh(item.expiresInSec)}</span>
                          </div>
                        </div>
                      </div>
                      {isBound ? (
                        <span className="u5-badge bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]">已绑定静态</span>
                      ) : (
                        <Button variant="secondary" disabled={actions.locked || actions.busy} onClick={() => adoptDynamicLease(item)}>
                          转为静态
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
