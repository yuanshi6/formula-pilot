import { DEFAULT_DATA, loadFormulaPilotData } from "../../src/core/settings";
import type { FormulaPilotData } from "../../src/core/settings";

// The original storage key has no .json extension. SiYuan can return text.
export function readStorage(raw: unknown) {
  if (typeof raw === "string" && raw.trim()) {
    try { raw = JSON.parse(raw); }
    catch { return { data: DEFAULT_DATA, canPersist: false }; }
  }
  return loadFormulaPilotData(raw);
}

// Replay only edits made since the last successful read/write.
export function mergePending(base: FormulaPilotData, local: FormulaPilotData, remote: FormulaPilotData): FormulaPilotData {
  const changes = <T extends object>(before: T, after: T) =>
    Object.fromEntries(Object.entries(after).filter(([key, value]) => before[key as keyof T] !== value));
  const usage = { ...remote.usage };
  for (const [id, entry] of Object.entries(local.usage)) {
    const delta = entry.usageCount - (base.usage[id]?.usageCount ?? 0);
    if (delta <= 0) continue;
    usage[id] = {
      usageCount: Math.min(1_000_000, (usage[id]?.usageCount ?? 0) + delta),
      lastUsedAt: Math.max(usage[id]?.lastUsedAt ?? 0, entry.lastUsedAt),
    };
  }
  return {
    ...remote, usage,
    preferences: { ...remote.preferences, ...changes(base.preferences, local.preferences) },
    lastModeByTemplateId: { ...remote.lastModeByTemplateId, ...changes(base.lastModeByTemplateId, local.lastModeByTemplateId) },
  };
}
