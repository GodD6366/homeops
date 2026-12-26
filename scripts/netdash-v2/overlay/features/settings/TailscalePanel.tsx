import { ConsoleLoading } from "../../components/ConsoleLoading";
import { useEffect, useState } from "react";

interface TailscaleStatus {
  online: boolean;
  state: "running" | "logout" | "not_installed" | "unavailable";
  addresses: string[];
  version: string;
  subnet: string | null;
  peersOnline: number | null;
  directPeers: number | null;
  relayPeers: number | null;
  luciUrl: string;
}

const labels = { running: "已连接", logout: "等待登录", not_installed: "未安装", unavailable: "服务不可用" };

export function useTailscale() {
  const [status, setStatus] = useState<TailscaleStatus>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    let loading = false;
    async function read() {
      if (loading || document.hidden || controller.signal.aborted) return;
      window.clearTimeout(timer);
      loading = true;
      try {
        const response = await fetch("/api/netdash/gateway?view=tailscale", {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        const result = await response.json() as { success: boolean; data?: TailscaleStatus };
        if (!response.ok || !result.success || !result.data) throw new Error();
        if (!controller.signal.aborted) {
          setStatus(result.data);
          setError("");
        }
      } catch {
        if (!controller.signal.aborted) {
          setStatus(undefined);
          setError("无法读取状态，请检查 OpenWrt 的 Tailscale LuCI 组件与读取权限。");
        }
      } finally {
        loading = false;
        if (!controller.signal.aborted) timer = window.setTimeout(read, 30000);
      }
    }
    void read();
    document.addEventListener("visibilitychange", read);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      document.removeEventListener("visibilitychange", read);
    };
  }, [revision]);
  const label = status ? labels[status.state] : error ? "状态不可用" : "正在读取";
  return { status, label, error, refresh: () => setRevision(n => n + 1) };
}

export function TailscalePanel() {
  const { status, label, error, refresh } = useTailscale();
  const rows = [
    ["节点版本", status?.version || "—"],
    ["Tailscale 地址", status?.addresses.join(" · ") || "—"],
    ["宣告子网", status?.subnet === "" ? "未宣告" : status?.subnet || "—"],
    ["在线节点", status?.peersOnline ?? "—"],
    ["直连 / 中继", status?.directPeers == null ? "—" : status.directPeers + " / " + status.relayPeers],
  ];
  return <section className="u5-m-card flex max-w-[920px] flex-col gap-4 p-4 lg:!rounded-none lg:!border-0 lg:!bg-transparent lg:p-0 lg:!shadow-none">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-3">
        <h2 className="u5-sec-title">Tailscale</h2>
        <span role="status" className={status?.online ? "text-[var(--u5-ok)]" : "text-[var(--u5-ink-2)]"}>{status || error ? label : null}</span>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className="u5-btn u5-btn-secondary" onClick={refresh}>刷新</button>
        {status && <a className="u5-btn u5-btn-primary" href={status.luciUrl} target="_blank" rel="noopener noreferrer">
          {status.state === "logout" ? "前往 LuCI 登录" : "打开 LuCI"}
        </a>}
      </div>
    </div>
    {error ? <p role="alert" className="text-[var(--u5-bad)]">{error}</p> : !status ? (
      <ConsoleLoading label="正在读取 Tailscale 状态" variant="settings" />
    ) : <>
      <dl className="grid grid-cols-1 gap-x-8 gap-y-3 text-[length:var(--u5-fs-sm)] sm:grid-cols-2">
        {rows.map(([title, value]) => <div key={title} className="flex min-w-0 justify-between gap-3">
          <dt className="shrink-0 text-[var(--u5-ink-3)]">{title}</dt>
          <dd className="u5-mono break-all text-right text-[var(--u5-ink)]">{value}</dd>
        </div>)}
      </dl>
      <p className="text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
        请在可访问路由器的网络中打开 LuCI，通过「服务 → Tailscale」登录或管理子网路由。
      </p>
    </>}
  </section>;
}
