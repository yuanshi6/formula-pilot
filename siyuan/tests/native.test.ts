import { expect, it, vi } from "vitest";
import { NativeMathCompletion } from "../src/math-completion";
import { FormulaPilotSurface } from "../src/surface";
import { generateDefaultStructuredFormula } from "../../src/core/templates";

it("keeps outer Tab order through a native nested completion, and removes handlers on unload", async () => {
  document.body.innerHTML = '<div class="protyle-util"><div class="block__icons"><span class="resize__move">公式</span></div><textarea></textarea></div>';
  const surface = new FormulaPilotSurface({
    onSearch: vi.fn(), onGuidedSubmit: vi.fn(), onCandidateHover: vi.fn(),
    onCandidateSelect: vi.fn(), onMoveSelection: vi.fn(), onPage: vi.fn(),
    onEscape: vi.fn(), onModeSelect: vi.fn(), onGuidedChange: vi.fn(),
    onGuidedDirect: vi.fn(), onGuidedCancel: vi.fn(),
  });
  const native = new NativeMathCompletion(surface, {
    getUsage: () => ({}), getPreferences: () => ({enableNumberShortcuts: true}),
    onCandidateSelected: (target, candidate) => {
      if (candidate.type === "function") native.insertGenerated(target, generateDefaultStructuredFormula(candidate, true));
    },
  });
  const field = document.querySelector("textarea")!;
  const input = async (text: string) => {
    field.setRangeText(text, field.selectionStart, field.selectionEnd, "end");
    field.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
    await Promise.resolve();
  };
  const press = (key: string, shiftKey = false) => field.dispatchEvent(new KeyboardEvent("keydown", {key, shiftKey, bubbles: true, cancelable: true}));
  const selected = () => field.value.slice(field.selectionStart, field.selectionEnd);
  native.start();
  try {
    field.focus();
    await input("\\分数");
    press("Enter");
    expect(selected()).toBe("a");
    await input("\\sqrt");
    press("Enter");
    expect(selected()).toBe("x");
    await input("123");
    press("Tab");
    expect(selected()).toBe("b");
    press("Tab", true);
    expect(selected()).toBe("123");
    press("Tab");
    await input("y");
    press("Tab");
    expect(field.value).toBe("\\frac{\\sqrt{123}}{y}");
    native.destroy();
    await input("\\fen");
    expect(surface.isVisible()).toBe(false);
  } finally {
    native.destroy();
    surface.destroy();
    document.body.replaceChildren();
  }
});
