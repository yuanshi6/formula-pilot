import { expect, it } from "vitest";
import { DEFAULT_DATA, recordUsage } from "../../src/core/settings";
import { readStorage, mergePending } from "../src/storage";
import manifest from "../plugin.json";

it("targets desktop, Android, iOS and browser hosts without HarmonyOS", () => {
  expect(manifest.backends.sort()).toEqual(["android","darwin","docker","ios","linux","windows"]);
  expect(manifest.frontends.sort()).toEqual(["browser-desktop","browser-mobile","desktop","desktop-window","mobile"]);
});

it("accepts extensionless text data without overwriting unreadable or newer data", () => {
  const data = { ...DEFAULT_DATA, usage: recordUsage({}, "frac", 1) };
  expect(readStorage(JSON.stringify(data)).data).toEqual(data);
  expect(readStorage(data).data).toEqual(data);
  expect(readStorage("{").canPersist).toBe(false);
  expect(readStorage('{"schemaVersion":2}').canPersist).toBe(false);
});

it("retains unsaved local edits while applying synced preferences and counts", () => {
  const base = { ...DEFAULT_DATA, usage: recordUsage({}, "frac", 1) };
  const local = { ...base, usage: recordUsage(base.usage, "frac", 2),
    preferences: { ...base.preferences, showPreview: false } };
  const remote = { ...base, usage: recordUsage(base.usage, "frac", 3),
    preferences: { ...base.preferences, enableNumberShortcuts: false } };
  const merged = mergePending(base, local, remote);
  expect(merged.preferences).toMatchObject({ showPreview: false, enableNumberShortcuts: false });
  expect(merged.usage.frac).toEqual({usageCount: 3, lastUsedAt: 3});
  expect(mergePending(merged, merged, DEFAULT_DATA)).toEqual(DEFAULT_DATA);
});
