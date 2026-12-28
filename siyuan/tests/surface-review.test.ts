// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { FormulaPilotSurface } from "../src/surface";
import { getCandidate, getDefaultParameterValues } from "../../src/core/catalog";

const setup = () => {
  const submit = vi.fn();
  const search = vi.fn((query: string) => {
    panel.renderCandidates({ candidates: [], query, searchable: true, selectedIndex: 0 });
  });
  const panel = new FormulaPilotSurface({
    onSearch: search, onGuidedSubmit: submit, onCandidateHover: vi.fn(),
    onCandidateSelect: vi.fn(), onMoveSelection: vi.fn(), onPage: vi.fn(),
    onEscape: vi.fn(), onModeSelect: vi.fn(), onGuidedChange: vi.fn(),
    onGuidedDirect: vi.fn(), onGuidedCancel: vi.fn(),
  });
  return { panel, submit, search };
};

afterEach(() => document.body.replaceChildren());

it("preserves IME ownership, then keeps the caret after updating results", async () => {
  const { panel, search } = setup();
  search("");
  const input = document.querySelector("input")!;
  input.dispatchEvent(new CompositionEvent("compositionstart"));
  input.value = "fen";
  input.dispatchEvent(new InputEvent("input", { isComposing: true }));
  expect(document.activeElement).toBe(input);
  input.value = "分数";
  input.dispatchEvent(new CompositionEvent("compositionend"));
  await Promise.resolve();
  expect(search).toHaveBeenLastCalledWith("分数");
  expect(document.querySelector("input")?.selectionStart).toBe(2);
  panel.destroy();
});

it("Enter advances to denominator, while composition Enter does not submit", () => {
  const { panel, submit } = setup();
  const candidate = getCandidate("fraction.guided");
  if (candidate?.type !== "function") throw Error("Fraction missing");
  panel.renderGuidedForm({ candidate, values: getDefaultParameterValues(candidate), issues: [] });
  const enter = (isComposing = false) => document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing }),
  );
  enter(true);
  expect(document.activeElement?.getAttribute("data-parameter-id")).toBe("numerator");
  enter();
  expect(document.activeElement?.getAttribute("data-parameter-id")).toBe("denominator");
  expect(submit).not.toHaveBeenCalled();
  enter();
  expect(submit).toHaveBeenCalledTimes(1);
  panel.destroy();
});

it("keeps an offscreen anchor inside the panned viewport after keyboard resize", () => {
  const viewport = Object.assign(new EventTarget(), { width: 360, height: 720, offsetLeft: 0, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  const { panel } = setup();
  try {
    panel.renderCandidates({ candidates: [], query: "", searchable: true, selectedIndex: 0,
      anchor: new DOMRect(700, 900, 50, 35) });
    Object.assign(viewport, { height: 280, offsetTop: 200 });
    viewport.dispatchEvent(new Event("resize"));
    const style = document.querySelector<HTMLElement>(".formula-pilot-surface")!.style;
    expect(style.getPropertyValue("--formula-pilot-top")).toBe("210px");
    expect(style.getPropertyValue("--formula-pilot-max-height")).toBe("260px");
  } finally {
    panel.destroy();
    vi.unstubAllGlobals();
  }
});
