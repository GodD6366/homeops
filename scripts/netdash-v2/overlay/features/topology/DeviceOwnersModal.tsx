import { tr } from "../../i18n/index.ts";
import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { useDeferPageUpdate } from "../../engine/pageUpdate.ts";
import {
  IconCheck as Check,
  IconPencil as Pencil,
  IconPlus as Plus,
  IconSearch as Search,
  IconTrash as Trash,
  IconX as X,
} from "../../components/v5/KubaiIcons";
import { HardwareGlyph } from "../../components/HardwareGlyph";
import { UniFiCheckbox } from "../../components/v5/UniFiPrimitives";
import type { DeviceOwnerPerson, DeviceOwnersSnapshot } from "../../telemetry";
import type { ClientDevice } from "../../types/network";
import { classifyDeviceCategory } from "./topologyTypes";
import {
  OWNER_COLOR_OPTIONS,
  isValidMacAddress,
  normalizeMacKey,
  ownerAvatarChar,
  resolveOwnerColor,
  saveDeviceOwners,
  type OwnerColorId,
} from "./deviceOwners";

interface DeviceOwnersModalProps {
  open: boolean;
  clients: ClientDevice[];
  owners?: DeviceOwnersSnapshot;
  initialPersonId?: string | null;
  onClose: () => void;
}

type DeviceFilterTab = "all" | "unassigned" | "selected" | "personal";

function makeTempPersonId(): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `p_${rand}`;
}

function serializeDraft(
  people: DeviceOwnerPerson[],
  assignments: Record<string, string>,
): string {
  const normalizedPeople = people.map((p, idx) => ({
    id: p.id,
    name: p.name.trim(),
    color: p.color,
    order: idx,
  }));
  const normalizedAssignments = Object.entries(assignments)
    .filter(([, personId]) => Boolean(personId))
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({ people: normalizedPeople, assignments: normalizedAssignments });
}

function isPointerOutside(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

export function DeviceOwnersModal({
  open,
  clients,
  owners,
  initialPersonId = null,
  onClose,
}: DeviceOwnersModalProps) {
  useDeferPageUpdate(open);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const addInputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);
  const titleId = useId();
  const addInputId = useId();
  const searchInputId = useId();

  const [people, setPeople] = useState<DeviceOwnerPerson[]>([]);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [baseline, setBaseline] = useState("");
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);

  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<OwnerColorId>("blue");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState<OwnerColorId>("blue");

  const [deviceQuery, setDeviceQuery] = useState("");
  const [deviceFilter, setDeviceFilter] = useState<DeviceFilterTab>("all");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // 仅在弹窗从关闭→打开的瞬间从快照初始化草稿，避免宿主 5s 轮询覆盖正在编辑的内容
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    const initPeople = (owners?.people ?? []).map((p, idx) => ({ ...p, order: idx }));
    const initAssignments: Record<string, string> = {};
    for (const [mac, pid] of Object.entries(owners?.assignments ?? {})) {
      const normalized = normalizeMacKey(mac);
      if (normalized && pid && initPeople.some((p) => p.id === pid)) {
        initAssignments[normalized] = pid;
      }
    }
    setPeople(initPeople);
    setAssignments(initAssignments);
    setBaseline(serializeDraft(initPeople, initAssignments));
    setSelectedPersonId(
      initialPersonId && initPeople.some((p) => p.id === initialPersonId)
        ? initialPersonId
        : (initPeople[0]?.id ?? null),
    );
    setNewName("");
    setNewColor(OWNER_COLOR_OPTIONS[initPeople.length % OWNER_COLOR_OPTIONS.length].id);
    setEditingId(null);
    setDeviceQuery("");
    setDeviceFilter("all");
    setError("");
    setConfirmDiscard(false);
  }, [open, owners, initialPersonId]);

  const isDirty = useMemo(
    () => open && serializeDraft(people, assignments) !== baseline,
    [open, people, assignments, baseline],
  );

  // 原生 <dialog> 模态开关与 Esc / 点击遮罩处理（兼容未实现 closedby 的 Safari）
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const requestClose = () => {
    if (saving) return;
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    onClose();
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;

    const onCancel = (e: Event) => {
      e.preventDefault();
      if (saving) return;
      if (isDirty && !confirmDiscard) {
        setConfirmDiscard(true);
        return;
      }
      setConfirmDiscard(false);
      onClose();
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = isPointerOutside(e, dialog);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && isPointerOutside(e, dialog)) {
        pressedOutside = false;
        if (saving) return;
        if (isDirty && !confirmDiscard) {
          setConfirmDiscard(true);
          return;
        }
        setConfirmDiscard(false);
        onClose();
      }
      pressedOutside = false;
    };

    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, [open, isDirty, confirmDiscard, saving, onClose]);

  const manageableClients = useMemo(() => {
    const byMac = new Map<string, ClientDevice>();
    for (const c of clients) {
      if (c.kind === "router-ap" || c.kind === "mesh-ap") continue;
      const mac = normalizeMacKey(c.mac);
      if (!isValidMacAddress(mac)) continue;
      if (!byMac.has(mac)) byMac.set(mac, c);
    }
    return [...byMac.entries()]
      .map(([mac, client]) => ({ mac, client }))
      .sort((a, b) => {
        if (a.client.online !== b.client.online) return a.client.online ? -1 : 1;
        return (a.client.alias || a.client.name).localeCompare(b.client.alias || b.client.name, "zh-CN");
      });
  }, [clients]);

  const personDeviceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { mac } of manageableClients) {
      const pid = assignments[mac];
      if (pid) counts.set(pid, (counts.get(pid) ?? 0) + 1);
    }
    return counts;
  }, [manageableClients, assignments]);

  const unassignedCount = useMemo(
    () => manageableClients.filter(({ mac }) => !assignments[mac]).length,
    [manageableClients, assignments],
  );

  const selectedPerson = useMemo(
    () => people.find((p) => p.id === selectedPersonId) ?? null,
    [people, selectedPersonId],
  );

  const filteredDevices = useMemo(() => {
    const q = deviceQuery.trim().toLowerCase();
    const personById = new Map(people.map((p) => [p.id, p]));
    return manageableClients.filter(({ mac, client }) => {
      const assignedId = assignments[mac];
      if (deviceFilter === "unassigned" && assignedId) return false;
      if (deviceFilter === "selected" && (!selectedPersonId || assignedId !== selectedPersonId)) return false;
      if (deviceFilter === "personal" && classifyDeviceCategory(client).key !== "cat-personal") return false;
      if (q) {
        const ownerName = assignedId ? personById.get(assignedId)?.name ?? "" : "";
        const hay = `${client.alias || ""} ${client.name} ${client.ip} ${mac} ${ownerName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [manageableClients, assignments, people, deviceFilter, selectedPersonId, deviceQuery]);

  const handleAddPerson = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setError(tr("请输入成员姓名"));
      return;
    }
    if (trimmed.length > 32) {
      setError(tr("成员姓名不能超过 32 个字符"));
      return;
    }
    if (people.some((p) => p.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      setError(tr("成员「{0}」已存在", trimmed));
      return;
    }
    const created: DeviceOwnerPerson = {
      id: makeTempPersonId(),
      name: trimmed,
      color: newColor,
      order: people.length,
    };
    const nextPeople = [...people, created];
    setPeople(nextPeople);
    setSelectedPersonId(created.id);
    setNewName("");
    setNewColor(OWNER_COLOR_OPTIONS[nextPeople.length % OWNER_COLOR_OPTIONS.length].id);
    setError("");
    setConfirmDiscard(false);
    addInputRef.current?.focus();
  };

  const startEditPerson = (person: DeviceOwnerPerson) => {
    setEditingId(person.id);
    setEditName(person.name);
    setEditColor((OWNER_COLOR_OPTIONS.some((c) => c.id === person.color) ? person.color : "blue") as OwnerColorId);
    setError("");
  };

  const commitEditPerson = (personId: string) => {
    const trimmed = editName.trim();
    if (!trimmed) {
      setError(tr("成员姓名不能为空"));
      return;
    }
    if (trimmed.length > 32) {
      setError(tr("成员姓名不能超过 32 个字符"));
      return;
    }
    if (people.some((p) => p.id !== personId && p.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      setError(tr("成员「{0}」已存在", trimmed));
      return;
    }
    setPeople((prev) => prev.map((p) => (p.id === personId ? { ...p, name: trimmed, color: editColor } : p)));
    setEditingId(null);
    setError("");
    setConfirmDiscard(false);
  };

  const removePerson = (personId: string) => {
    setPeople((prev) => prev.filter((p) => p.id !== personId).map((p, idx) => ({ ...p, order: idx })));
    setAssignments((prev) => {
      const next: Record<string, string> = {};
      for (const [mac, pid] of Object.entries(prev)) {
        if (pid !== personId) next[mac] = pid;
      }
      return next;
    });
    if (selectedPersonId === personId) {
      const rest = people.filter((p) => p.id !== personId);
      setSelectedPersonId(rest[0]?.id ?? null);
    }
    if (editingId === personId) setEditingId(null);
    setError("");
    setConfirmDiscard(false);
  };

  const setDeviceOwner = (mac: string, personId: string | null) => {
    setAssignments((prev) => {
      const next = { ...prev };
      if (!personId) delete next[mac];
      else next[mac] = personId;
      return next;
    });
    setConfirmDiscard(false);
  };

  const toggleDeviceForSelected = (mac: string) => {
    if (!selectedPerson) return;
    setDeviceOwner(mac, assignments[mac] === selectedPerson.id ? null : selectedPerson.id);
  };

  const assignAllFilteredToSelected = () => {
    if (!selectedPerson || filteredDevices.length === 0) return;
    setAssignments((prev) => {
      const next = { ...prev };
      for (const { mac } of filteredDevices) {
        next[mac] = selectedPerson.id;
      }
      return next;
    });
    setConfirmDiscard(false);
  };

  const unassignAllFilteredFromSelected = () => {
    if (!selectedPerson || filteredDevices.length === 0) return;
    setAssignments((prev) => {
      const next = { ...prev };
      for (const { mac } of filteredDevices) {
        if (next[mac] === selectedPerson.id) delete next[mac];
      }
      return next;
    });
    setConfirmDiscard(false);
  };

  const handleSave = async () => {
    if (saving) return;
    let draftPeople = people;
    if (editingId) {
      const trimmed = editName.trim();
      if (!trimmed) {
        setError(tr("成员姓名不能为空"));
        return;
      }
      if (trimmed.length > 32) {
        setError(tr("成员姓名不能超过 32 个字符"));
        return;
      }
      if (people.some((p) => p.id !== editingId && p.name.trim().toLowerCase() === trimmed.toLowerCase())) {
        setError(tr("成员「{0}」已存在", trimmed));
        return;
      }
      draftPeople = people.map((p) => (p.id === editingId ? { ...p, name: trimmed, color: editColor } : p));
      setPeople(draftPeople);
      setEditingId(null);
    }
    setSaving(true);
    setError("");
    try {
      const orderedPeople = draftPeople.map((p, idx) => ({ ...p, order: idx }));
      const saved = await saveDeviceOwners({ people: orderedPeople, assignments });
      setBaseline(serializeDraft(saved.people, saved.assignments));
      setConfirmDiscard(false);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("保存失败，请重试"));
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="fixed inset-0 z-[var(--u5-z-modal)] m-auto flex max-h-[min(86dvh,760px)] w-[min(94vw,920px)] flex-col overflow-hidden overscroll-contain rounded-[var(--u5-r-modal)] border border-[var(--u5-border)] bg-[var(--u5-surface)] p-0 text-[var(--u5-ink)] shadow-[var(--u5-shadow-modal)] backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-[var(--u5-backdrop)] backdrop:backdrop-blur-[4px]"
    >
      {/* Header */}
      <header className="flex items-start justify-between gap-3 border-b border-[var(--u5-hairline)] px-5 py-4">
        <div className="min-w-0">
          <h1 id={titleId} className="text-[length:var(--u5-fs-lg)] font-semibold tracking-[-0.015em] text-[var(--u5-ink)]">
            {tr("成员与设备归属")}
          </h1>
          <p className="mt-0.5 text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-2)]">
            {tr("先添加家庭成员，再勾选或指定每台设备归属，即可在拓扑图中按人聚合查看。")}
          </p>
        </div>
        <button
          type="button"
          onClick={requestClose}
          disabled={saving}
          aria-label={tr("关闭弹窗")}
          className="grid size-9 shrink-0 place-items-center rounded-[var(--u5-r-sm)] text-[var(--u5-ink-2)] hover:bg-[var(--u5-hover)] hover:text-[var(--u5-ink)]"
        >
          <X size={16} />
        </button>
      </header>

      {/* Body */}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[308px_minmax(0,1fr)]">
        {/* Left: People Manager */}
        <section
          aria-label={tr("家庭成员列表")}
          className="u5-pane-scroll flex min-h-0 flex-col gap-3 border-b border-[var(--u5-hairline)] bg-[var(--u5-subtle)]/40 p-4 md:border-r md:border-b-0"
        >
          <form onSubmit={handleAddPerson} className="flex flex-col gap-2.5">
            <label htmlFor={addInputId} className="text-[length:var(--u5-fs-xs)] font-medium text-[var(--u5-ink-2)]">
              {tr("新增成员")}
            </label>
            <div className="flex items-center gap-1.5">
              <input
                ref={addInputRef}
                id={addInputId}
                type="text"
                maxLength={32}
                value={newName}
                onChange={(e) => {
                  setNewName(e.target.value);
                  if (error) setError("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && e.nativeEvent.isComposing) {
                    e.preventDefault();
                  }
                }}
                placeholder={tr("成员名称（如：爸爸、妈妈）")}
                className="u5-input min-w-0 flex-1"
              />
              <button
                type="submit"
                className="u5-btn u5-btn-primary shrink-0"
                aria-label={tr("添加成员")}
              >
                <Plus size={14} />
                <span>{tr("添加")}</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-0.5" role="group" aria-label={tr("选择成员标识色")}>
              {OWNER_COLOR_OPTIONS.map((opt) => {
                const active = newColor === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-label={opt.label}
                    aria-pressed={active}
                    title={opt.label}
                    onClick={() => setNewColor(opt.id)}
                    className={`grid size-5 shrink-0 place-items-center rounded-full transition-transform ${
                      active ? "scale-110" : "opacity-80 hover:opacity-100"
                    }`}
                    style={{
                      backgroundColor: opt.hex,
                      boxShadow: active ? `0 0 0 2px var(--u5-surface), 0 0 0 4px ${opt.hex}` : undefined,
                    }}
                  >
                    {active && <Check size={11} className="text-white" strokeWidth={2.8} />}
                  </button>
                );
              })}
            </div>
          </form>

          <div className="border-t border-[var(--u5-hairline)] pt-3">
            <div className="mb-2 flex items-center justify-between text-[length:var(--u5-fs-xs)] font-medium text-[var(--u5-ink-3)]">
              <span>{tr("成员 ({0})", people.length)}</span>
              <span>{tr("未分配 {0} 台", unassignedCount)}</span>
            </div>

            {people.length === 0 ? (
              <div className="rounded-[var(--u5-r-sm)] border border-dashed border-[var(--u5-border)] bg-[var(--u5-surface)] px-3 py-5 text-center text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
                {tr("还没有成员，先在上方添加一个吧。")}
              </div>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {people.map((person) => {
                  const isSelected = selectedPersonId === person.id;
                  const isEditing = editingId === person.id;
                  const count = personDeviceCounts.get(person.id) ?? 0;
                  const hex = resolveOwnerColor(person.color);

                  if (isEditing) {
                    return (
                      <li
                        key={person.id}
                        className="rounded-[var(--u5-r-sm)] border border-[var(--u5-blue)] bg-[var(--u5-surface)] p-2.5"
                      >
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            maxLength={32}
                            autoFocus
                            aria-label={tr("编辑成员名称")}
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                commitEditPerson(person.id);
                              }
                              if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                                e.stopPropagation();
                                setEditingId(null);
                              }
                            }}
                            className="u5-input min-w-0 flex-1"
                          />
                          <button
                            type="button"
                            onClick={() => commitEditPerson(person.id)}
                            aria-label={tr("确认修改成员")}
                            className="u5-btn u5-btn-primary u5-btn-icon"
                          >
                            <Check size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            aria-label={tr("取消修改成员")}
                            className="u5-btn u5-btn-secondary u5-btn-icon"
                          >
                            <X size={14} />
                          </button>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {OWNER_COLOR_OPTIONS.map((opt) => {
                            const active = editColor === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                aria-label={opt.label}
                                aria-pressed={active}
                                onClick={() => setEditColor(opt.id)}
                                className={`grid size-5 place-items-center rounded-full ${
                                  active ? "ring-2 ring-[var(--u5-ink)] ring-offset-1 ring-offset-[var(--u5-surface)]" : "opacity-80 hover:opacity-100"
                                }`}
                                style={{ backgroundColor: opt.hex }}
                              >
                                {active && <Check size={10} className="text-white" strokeWidth={2.8} />}
                              </button>
                            );
                          })}
                        </div>
                      </li>
                    );
                  }

                  return (
                    <li
                      key={person.id}
                      className={`group flex items-center gap-1.5 rounded-[var(--u5-r-sm)] border px-2 py-1.5 transition-colors ${
                        isSelected
                          ? "border-[var(--u5-blue)] bg-[var(--u5-selected)]"
                          : "border-transparent bg-[var(--u5-surface)] hover:border-[var(--u5-border)]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedPersonId(person.id)}
                        aria-pressed={isSelected}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <span
                          className="grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white"
                          style={{ backgroundColor: hex }}
                          aria-hidden="true"
                        >
                          {ownerAvatarChar(person.name)}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink)]">
                          {person.name}
                        </span>
                        <span className="u5-mono shrink-0 rounded-full bg-[var(--u5-subtle)] px-1.5 py-0.5 text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-2)]">
                          {count}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => startEditPerson(person)}
                        aria-label={tr("编辑成员 {0}", person.name)}
                        title={tr("编辑")}
                        className="grid size-7 shrink-0 place-items-center rounded-[var(--u5-r-xs)] text-[var(--u5-ink-3)] hover:bg-[var(--u5-hover)] hover:text-[var(--u5-ink)]"
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removePerson(person.id)}
                        aria-label={tr("删除成员 {0}", person.name)}
                        title={tr("删除（设备将回到未分配）")}
                        className="grid size-7 shrink-0 place-items-center rounded-[var(--u5-r-xs)] text-[var(--u5-ink-3)] hover:bg-[var(--u5-bad-soft)] hover:text-[var(--u5-bad)]"
                      >
                        <Trash size={13} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        {/* Right: Device Assignment */}
        <section aria-label={tr("设备归属分配")} className="flex min-h-0 flex-col overflow-hidden">
          <div className="flex flex-col gap-2.5 border-b border-[var(--u5-hairline)] px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <search className="min-w-[180px] flex-1">
                <label htmlFor={searchInputId} className="sr-only">
                  {tr("搜索设备")}
                </label>
                <div className="u5-search">
                  <Search size={14} className="shrink-0 text-[var(--u5-ink-3)]" />
                  <input
                    id={searchInputId}
                    type="search"
                    value={deviceQuery}
                    onChange={(e) => setDeviceQuery(e.target.value)}
                    placeholder={tr("搜索设备名 / IP / MAC / 归属人")}
                  />
                </div>
              </search>
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label={tr("筛选设备范围")}>
                {(
                  [
                    { id: "all", label: tr("全部 ({0})", manageableClients.length) },
                    { id: "unassigned", label: tr("未分配 ({0})", unassignedCount) },
                    ...(selectedPerson
                      ? [
                          {
                            id: "selected" as DeviceFilterTab,
                            label: tr("{0} ({1})", selectedPerson.name, personDeviceCounts.get(selectedPerson.id) ?? 0),
                          },
                        ]
                      : []),
                    { id: "personal", label: tr("个人终端") },
                  ] as Array<{ id: DeviceFilterTab; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={deviceFilter === tab.id}
                    onClick={() => setDeviceFilter(tab.id)}
                    className={`rounded-full px-2.5 py-1 text-[length:var(--u5-fs-xs)] font-medium transition-colors ${
                      deviceFilter === tab.id
                        ? "bg-[var(--u5-blue)] text-white"
                        : "bg-[var(--u5-subtle)] text-[var(--u5-ink-2)] hover:bg-[var(--u5-hover)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {selectedPerson && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--u5-r-sm)] bg-[var(--u5-subtle)]/70 px-3 py-2 text-[length:var(--u5-fs-xs)]">
                <span className="flex items-center gap-1.5 text-[var(--u5-ink-2)]">
                  <span
                    className="inline-block size-2.5 rounded-full"
                    style={{ backgroundColor: resolveOwnerColor(selectedPerson.color) }}
                    aria-hidden="true"
                  />
                  <span>
                    {tr("勾选下方设备可直接归入「{0}」", selectedPerson.name)}
                  </span>
                </span>
                {filteredDevices.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={assignAllFilteredToSelected}
                      className="font-medium text-[var(--u5-blue)] hover:underline"
                    >
                      {tr("全选当前 ({0})", filteredDevices.length)}
                    </button>
                    <button
                      type="button"
                      onClick={unassignAllFilteredFromSelected}
                      className="text-[var(--u5-ink-3)] hover:text-[var(--u5-ink)] hover:underline"
                    >
                      {tr("移出当前")}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="u5-pane-scroll min-h-0 flex-1 divide-y divide-[var(--u5-hairline)] overflow-y-auto px-4">
            {filteredDevices.length === 0 ? (
              <div className="py-12 text-center text-[length:var(--u5-fs-sm)] text-[var(--u5-ink-3)]">
                {tr("当前筛选条件下没有可分配的设备")}
              </div>
            ) : (
              filteredDevices.map(({ mac, client }) => {
                const assignedId = assignments[mac] ?? "";
                const checked = Boolean(selectedPerson && assignedId === selectedPerson.id);
                const displayName = client.alias || client.name;
                return (
                  <div key={mac} className="flex min-h-[54px] items-center gap-2.5 py-2">
                    {selectedPerson && (
                      <UniFiCheckbox
                        checked={checked}
                        onChange={() => toggleDeviceForSelected(mac)}
                        ariaLabel={tr("将 {0} 归属给 {1}", displayName, selectedPerson.name)}
                      />
                    )}
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-[var(--u5-r-xs)] bg-[var(--u5-subtle)]">
                      <HardwareGlyph kind={client.kind} size="xs" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[length:var(--u5-fs-sm)] font-medium text-[var(--u5-ink)]">
                          {displayName}
                        </span>
                        <span
                          className={`inline-block size-1.5 shrink-0 rounded-full ${
                            client.online ? "bg-[var(--u5-ok)]" : "bg-[var(--u5-offline)]"
                          }`}
                          aria-label={client.online ? tr("在线") : tr("离线")}
                        />
                      </div>
                      <div className="u5-mono truncate text-[length:var(--u5-fs-xs)] text-[var(--u5-ink-3)]">
                        {client.ip && client.ip !== "—" ? `${client.ip} · ${mac}` : mac}
                      </div>
                    </div>
                    <select
                      aria-label={tr("选择 {0} 的归属成员", displayName)}
                      value={assignedId}
                      disabled={people.length === 0}
                      onChange={(e) => setDeviceOwner(mac, e.target.value || null)}
                      className="u5-input !h-8 w-[124px] shrink-0 text-[length:var(--u5-fs-xs)]"
                    >
                      <option value="">{tr("未分配")}</option>
                      {people.map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.name}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* Footer */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--u5-hairline)] px-5 py-3">
        <div className="min-w-0 flex-1 text-[length:var(--u5-fs-sm)]">
          {error ? (
            <span role="alert" className="text-[var(--u5-bad)]">
              {error}
            </span>
          ) : confirmDiscard ? (
            <span role="status" className="text-[var(--u5-warn)]">
              {tr("有未保存的修改，确认放弃更改吗？")}
            </span>
          ) : (
            <span className="text-[var(--u5-ink-3)]">
              {isDirty ? tr("已修改，点击保存后生效") : tr("按设备 MAC 持久化保存，换 IP 不丢失归属")}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {confirmDiscard ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscard(false);
                  onClose();
                }}
                className="u5-btn u5-btn-danger"
              >
                {tr("放弃更改")}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="u5-btn u5-btn-secondary"
              >
                {tr("继续编辑")}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={saving}
                onClick={requestClose}
                className="u5-btn u5-btn-secondary"
              >
                {tr("取消")}
              </button>
              <button
                type="button"
                disabled={saving || !isDirty}
                onClick={() => void handleSave()}
                className="u5-btn u5-btn-primary"
              >
                {saving ? tr("保存中…") : tr("保存配置")}
              </button>
            </>
          )}
        </div>
      </footer>
    </dialog>
  );
}
