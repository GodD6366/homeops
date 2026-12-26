import { telemetryStore } from "../../store/telemetryStore";
import type { MihomoMode } from "../../types/network";

type Action =
  | { action: "select-proxy"; group: string; proxy: string; confirm: true }
  | { action: "set-mode"; mode: MihomoMode; persistToUci: false; confirm: true }
  | { action: "test-group-delay"; group: string };

async function invoke(action: Action): Promise<string> {
  const response = await fetch("/api/netdash/clash", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action),
    signal: AbortSignal.timeout(30_000),
  });
  const body: { success: boolean; data?: { message?: string } } = await response.json();
  if (!response.ok || !body.success) throw new Error(body.data?.message || "操作未完成，请检查 Clash 连接");
  return body.data?.message || "操作完成";
}

let pending = false;
async function run(action: () => Promise<string>) {
  if (pending) return;
  pending = true;
  try {
    const message = await action();
    window.parent.postMessage("netdash:proxy-updated", location.origin);
    window.dispatchEvent(new CustomEvent("homeops:proxy-status", { detail: message }));
  } catch (error) {
    console.error("Clash 操作失败", error);
    window.dispatchEvent(new CustomEvent("homeops:proxy-status", {
      detail: error instanceof Error ? error.message : "操作失败，请重试",
    }));
  } finally {
    pending = false;
  }
}

export const proxyActions = {
  onChangeMode: (mode: MihomoMode) => run(() => invoke({ action: "set-mode", mode, persistToUci: false, confirm: true })),
  async onSelectProxy(group: string, proxy: string) {
    if (window.confirm(`将「${group}」切换至「${proxy}」？`)) {
      await run(() => invoke({ action: "select-proxy", group, proxy, confirm: true }));
    }
  },
  onTestDelay: (group?: string) => run(async () => {
    if (group) return invoke({ action: "test-group-delay", group });
    const groups = telemetryStore.getSnapshot().proxyGroups.filter(item => item.options.length);
    if (!groups.length) throw new Error("暂无可测速的策略组");
    if (groups.length > 1 && !window.confirm(`将依次测试 ${groups.length} 个策略组的延迟，继续吗？`)) return "已取消测速";
    for (const item of groups) await invoke({ action: "test-group-delay", group: item.name });
    return `已完成 ${groups.length} 个策略组的延迟测试`;
  }),
  async onUpdateRules() {
    window.parent.location.assign("/admin/netdash/v2/clash?tab=rules");
  },
  // HomeOps 的连接全部标记为不可终止，保留上游组件的回调签名。
  async onTerminateFlow() {},
};
