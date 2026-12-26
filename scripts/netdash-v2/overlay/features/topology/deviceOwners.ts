import { telemetryStore } from "../../store/telemetryStore";
import type { DeviceOwnerPerson, DeviceOwnersSnapshot } from "../../telemetry";
import type { ClientDevice } from "../../types/network";

export const UNASSIGNED_PERSON_ID = "__unassigned__";
export const UNASSIGNED_PERSON_KEY = "person:unassigned";

export const OWNER_COLOR_OPTIONS = [
  { id: "blue", label: "海蓝", hex: "#2563eb" },
  { id: "emerald", label: "翠绿", hex: "#059669" },
  { id: "violet", label: "紫罗兰", hex: "#7c3aed" },
  { id: "amber", label: "琥珀", hex: "#d97706" },
  { id: "rose", label: "玫红", hex: "#e11d48" },
  { id: "cyan", label: "青蓝", hex: "#0891b2" },
  { id: "indigo", label: "靛蓝", hex: "#4f46e5" },
  { id: "teal", label: "松绿", hex: "#0d9488" },
] as const;

export type OwnerColorId = (typeof OWNER_COLOR_OPTIONS)[number]["id"];

const OWNER_COLOR_MAP = new Map<string, string>(
  OWNER_COLOR_OPTIONS.map((item) => [item.id, item.hex]),
);

export function normalizeMacKey(mac: string | undefined): string {
  return (mac ?? "").trim().replace(/-/g, ":").toUpperCase();
}

export function isValidMacAddress(mac: string): boolean {
  return /^(?:[A-F0-9]{2}:){5}[A-F0-9]{2}$/.test(normalizeMacKey(mac));
}

export function resolveOwnerColor(color?: string): string {
  if (!color) return "#2563eb";
  return OWNER_COLOR_MAP.get(color) ?? "#2563eb";
}

export function ownerAvatarChar(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const chars = Array.from(trimmed);
  return (chars[0] ?? "?").toUpperCase();
}

export function personBucketKey(personId: string): string {
  return `person:${personId}`;
}

export function resolveClientOwner(
  client: Pick<ClientDevice, "mac" | "ownerId" | "ownerName" | "ownerColor">,
  owners?: DeviceOwnersSnapshot,
): DeviceOwnerPerson | undefined {
  const people = owners?.people ?? [];
  const assignments = owners?.assignments ?? {};
  const mac = normalizeMacKey(client.mac);
  const assignedId = (mac && assignments[mac]) || client.ownerId;
  if (!assignedId) return undefined;
  const matched = people.find((person) => person.id === assignedId);
  if (matched) return matched;
  if (client.ownerId && client.ownerName) {
    return {
      id: client.ownerId,
      name: client.ownerName,
      color: client.ownerColor || "blue",
      order: Number.MAX_SAFE_INTEGER,
    };
  }
  return undefined;
}

/** 立即将已保存的成员与归属映射到前端遥测状态，并通知宿主刷新。 */
export function applyDeviceOwnersToStore(config: DeviceOwnersSnapshot): void {
  const snap = telemetryStore.getSnapshot();
  const personById = new Map(config.people.map((person) => [person.id, person]));
  const nextClients = snap.clients.map((client) => {
    const mac = normalizeMacKey(client.mac);
    const ownerId = mac ? config.assignments[mac] : undefined;
    const owner = ownerId ? personById.get(ownerId) : undefined;
    return {
      ...client,
      ownerId: owner?.id,
      ownerName: owner?.name,
      ownerColor: owner?.color,
    };
  });

  telemetryStore.receiveHomeops({
    ...snap,
    homeops: snap.homeops
      ? { ...snap.homeops, deviceOwners: config }
      : { pings: [], deviceOwners: config },
    clients: nextClients,
  });

  try {
    if (window.parent !== window) {
      window.parent.postMessage("netdash:devices-updated", location.origin);
    }
  } catch (err) {
    void err;
  }
}

interface OwnersApiResponse {
  success?: boolean;
  data?: {
    message?: string;
    people?: DeviceOwnerPerson[];
    assignments?: Record<string, string>;
    updatedAt?: number;
  };
}

function parseOwnersResponse(res: Response, json: OwnersApiResponse): DeviceOwnersSnapshot {
  if (!res.ok || !json.success || !json.data || !Array.isArray(json.data.people)) {
    throw new Error(json.data?.message || "保存成员与设备归属失败，请重试");
  }
  return {
    people: json.data.people,
    assignments: json.data.assignments ?? {},
    updatedAt: typeof json.data.updatedAt === "number" ? json.data.updatedAt : Date.now(),
  };
}

export async function saveDeviceOwners(payload: {
  people: Array<Pick<DeviceOwnerPerson, "id" | "name" | "color" | "order">>;
  assignments: Record<string, string>;
}): Promise<DeviceOwnersSnapshot> {
  const res = await fetch("/api/netdash/device-owners", {
    method: "PUT",
    signal: AbortSignal.timeout(15_000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as OwnersApiResponse;
  const saved = parseOwnersResponse(res, json);
  applyDeviceOwnersToStore(saved);
  return saved;
}

export async function assignSingleDeviceOwner(
  mac: string,
  personId: string | null,
): Promise<DeviceOwnersSnapshot> {
  const normalizedMac = normalizeMacKey(mac);
  if (!isValidMacAddress(normalizedMac)) {
    throw new Error("设备缺少有效的 MAC 地址");
  }
  const res = await fetch("/api/netdash/device-owners", {
    method: "PATCH",
    signal: AbortSignal.timeout(15_000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mac: normalizedMac, personId }),
  });
  const json = (await res.json()) as OwnersApiResponse;
  const saved = parseOwnersResponse(res, json);
  applyDeviceOwnersToStore(saved);
  return saved;
}
