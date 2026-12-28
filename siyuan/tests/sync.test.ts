import { expect, it, vi } from "vitest";
import { DEFAULT_DATA } from "../../src/core/settings";
import FormulaPilot from "../src/index";

const api = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), items: [] as Array<{createActionElement(): HTMLInputElement}> }));
vi.mock("siyuan", () => ({
  Plugin: class {
    eventBus = { on: vi.fn(), off: vi.fn() };
    i18n = {};
    addCommand() {}
    loadData = api.load;
    saveData = api.save;
  },
  Setting: class { addItem(item: typeof api.items[number]) { api.items.push(item); } },
  showMessage: vi.fn(),
}));

it("merges a remote update before flushing a pending local toggle on unload", async () => {
  const plugin = new FormulaPilot({} as ConstructorParameters<typeof FormulaPilot>[0]);
  api.load.mockResolvedValueOnce("").mockResolvedValueOnce(JSON.stringify({
    ...DEFAULT_DATA, preferences: { ...DEFAULT_DATA.preferences, enableNumberShortcuts: false },
  }));
  await plugin.onload();
  const preview = api.items[0].createActionElement();
  preview.checked = false;
  preview.dispatchEvent(new Event("change"));
  await plugin.onDataChanged();
  await plugin.onunload();
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(api.save.mock.calls[0][1].preferences).toMatchObject({
    showPreview: false, enableNumberShortcuts: false,
  });
});

it("leaves a partially filled slash-command form open during sync", async () => {
  const plugin = new FormulaPilot({} as ConstructorParameters<typeof FormulaPilot>[0]);
  api.load.mockResolvedValue(DEFAULT_DATA);
  await plugin.onload();
  const element = document.createElement("div");
  document.body.append(element);
  const range = document.createRange();
  range.selectNodeContents(element);
  const command = plugin.protyleSlash.find(entry => entry.id === "formula-pilot-fraction")!;
  const editor = { protyle: { element, wysiwyg: { element }, toolbar: { range } } };
  command.callback(editor as unknown as Parameters<typeof command.callback>[0], element);
  document.querySelector<HTMLButtonElement>(".formula-pilot-mode-row")!.click();
  const field = document.querySelector<HTMLInputElement>('[data-parameter-id="numerator"]')!;
  field.value = "x+1";
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await plugin.onDataChanged();
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe("x+1");
  await plugin.onunload();
  element.remove();
});
