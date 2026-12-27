import type * as QueryDetector from "../src/editor/query-detector";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getCandidate, getDefaultParameterValues } from "../src/core/catalog";
import { DEFAULT_DATA, DEFAULT_PREFERENCES } from "../src/core/settings";
import { generateStructuredFormula } from "../src/core/templates";
import type { GeneratedFormula, GuidedMode, UsageSnapshot } from "../src/core/types";
import { createFormulaPilotEditorExtension } from "../src/editor/controller";
import type {
  FormulaPilotControllerHandle,
  FormulaPilotRuntime,
} from "../src/editor/runtime";

class TestRuntime implements FormulaPilotRuntime {
  controller: FormulaPilotControllerHandle | undefined;
  active: FormulaPilotControllerHandle | undefined;

  getPreferences() {
    return DEFAULT_PREFERENCES;
  }

  getUsageSnapshot(): UsageSnapshot {
    return Object.freeze({});
  }

  getLastMode(_stableId: string): GuidedMode | undefined {
    return undefined;
  }

  recordInsertion(_stableId: string): void {}
  recordMode(_stableId: string, _mode: GuidedMode): void {}

  registerController(controller: FormulaPilotControllerHandle): void {
    this.controller = controller;
  }

  unregisterController(controller: FormulaPilotControllerHandle): void {
    if (this.controller === controller) this.controller = undefined;
  }

  getController(view: EditorView): FormulaPilotControllerHandle | undefined {
    return this.controller?.view === view ? this.controller : undefined;
  }

  activate(controller: FormulaPilotControllerHandle): void {
    this.active = controller;
  }

  deactivate(controller: FormulaPilotControllerHandle): void {
    if (this.active === controller) this.active = undefined;
  }

  isActive(controller: FormulaPilotControllerHandle): boolean {
    return this.active === controller;
  }

  getData() {
    return DEFAULT_DATA;
  }
}

const views: EditorView[] = [];

afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  document.body.replaceChildren();
});

describe("placeholder keyboard ownership", () => {
  it("keeps the controller active and owns Tab after direct insertion", () => {
    const runtime = new TestRuntime();
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "\\li",
        extensions: [createFormulaPilotEditorExtension(runtime)],
      }),
    });
    views.push(view);

    const formula: GeneratedFormula = {
      latex: "\\lim_{x\\to 0} f(x)",
      placeholders: [
        { id: "variable", from: 6, to: 7 },
        { id: "target", from: 11, to: 12 },
        { id: "expression", from: 14, to: 18 },
      ],
      cursorEnd: 18,
    };
    const controller = runtime.controller;
    expect(controller).toBeDefined();
    const testController = controller as FormulaPilotControllerHandle & {
      insertGenerated(
        stableId: string,
        query: { from: number; to: number; raw: string; query: string },
        generated: GeneratedFormula,
      ): void;
    };
    testController.insertGenerated(
      "structured.limit.general",
      { from: 0, to: 3, raw: "\\li", query: "li" },
      formula,
    );

    expect(runtime.active).toBe(controller);
    expect(view.state.doc.toString()).toBe(formula.latex);
    expect(view.state.selection.main.from).toBe(6);
    expect(view.state.selection.main.to).toBe(7);

    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    view.contentDOM.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe(formula.latex);
    expect(view.state.selection.main.from).toBe(11);
    expect(view.state.selection.main.to).toBe(12);
  });

  it("runs before a lower-priority editor Tab handler", () => {
    const runtime = new TestRuntime();
    const parent = document.createElement("div");
    document.body.append(parent);
    const fallbackTabHandler = EditorView.domEventHandlers({
      keydown(event, view) {
        if (event.key !== "Tab") return false;
        event.preventDefault();
        view.dispatch({ changes: { from: 0, insert: "\t" } });
        return true;
      },
    });
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: "\\li",
        extensions: [fallbackTabHandler, createFormulaPilotEditorExtension(runtime)],
      }),
    });
    views.push(view);

    const controller = runtime.controller as FormulaPilotControllerHandle & {
      insertGenerated(
        stableId: string,
        query: { from: number; to: number; raw: string; query: string },
        generated: GeneratedFormula,
      ): void;
    };
    controller.insertGenerated(
      "fraction.guided",
      { from: 0, to: 3, raw: "\\li", query: "li" },
      {
        latex: "\\frac{a}{b}",
        placeholders: [
          { id: "numerator", from: 6, to: 7 },
          { id: "denominator", from: 9, to: 10 },
        ],
        cursorEnd: 11,
      },
    );

    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    );

    expect(view.state.doc.toString()).toBe("\\frac{a}{b}");
    expect(view.state.selection.main.from).toBe(9);
    expect(view.state.selection.main.to).toBe(10);
  });

  it("uses aligned for direct custom environments and exposes only the body placeholder", () => {
    const runtime = new TestRuntime();
    const parent = document.createElement("div");
    document.body.append(parent);
    const queryRaw = "\\environment";
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: queryRaw,
        extensions: [createFormulaPilotEditorExtension(runtime)],
      }),
    });
    views.push(view);

    const candidate = getCandidate("environment.custom");
    if (candidate.type !== "function") throw new Error("Expected custom environment function");
    const values = getDefaultParameterValues(candidate);
    const formula = generateStructuredFormula(candidate, values, true);
    expect(formula.latex).toBe("\\begin{aligned}a&=b+c\\\\d&=e+f\\end{aligned}");
    expect(formula.placeholders.map((placeholder) => placeholder.id)).toEqual(["body"]);

    const controller = runtime.controller as FormulaPilotControllerHandle & {
      insertGenerated(
        stableId: string,
        query: { from: number; to: number; raw: string; query: string },
        generated: GeneratedFormula,
      ): void;
    };
    controller.insertGenerated(
      candidate.stableId,
      { from: 0, to: queryRaw.length, raw: queryRaw, query: "environment" },
      formula,
    );

    expect(view.state.doc.toString()).toBe(formula.latex);
    expect(view.state.selection.main.from).toBe(formula.placeholders[0]?.from);
    expect(view.state.selection.main.to).toBe(formula.placeholders[0]?.to);
    expect(view.state.selection.main.to - view.state.selection.main.from).toBe("a&=b+c\\\\d&=e+f".length);
  });
});

// Supply only the math context. Keep the real query parser and CM transactions.
vi.mock("../src/editor/query-detector", async (importOriginal) => {
  const original = await importOriginal<typeof QueryDetector>();
  return {
    ...original,
    extractFormulaQuery(state: EditorState) {
      const selection = state.selection.main;
      return selection.empty
        ? original.extractQueryFromLine(state.doc.sliceString(0, selection.head))
        : null;
    },
  };
});

function editor() {
  const runtime = new TestRuntime();
  const view = new EditorView({
    parent: document.body,
    extensions: [createFormulaPilotEditorExtension(runtime)],
  });
  views.push(view);
  return {
    view,
    type: (text: string) => view.dispatch(view.state.replaceSelection(text)),
    key: (key: string) => view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    ),
    check: (state: string) => expect(runtime.controller?.getDebugSnapshot()).toMatchObject({ state }),
  };
}

describe("completion recovery", () => {
  it("opens on a single slash, ignores a row break", () => {
    const { type, check } = editor();
    type("\\");
    check("CandidateOpen");
    expect(document.querySelector(".formula-pilot-candidate-row")).not.toBeNull();
    type("\\");
    check("Idle");
  });

  it("forgets dismissal when the same prefix is retyped at the same offset", () => {
    const { view, type, key, check } = editor();
    type("abc\\f");
    key("Escape");
    check("Idle");
    view.dispatch({ changes: { from: 4, to: 5 } });
    type("f");
    check("CandidateOpen");
  });

  it("keeps the denominator after inserting a nested root into the numerator", () => {
    const { view, type, key, check } = editor();
    type("\\分数");
    key("Enter");
    key("2");
    check("PlaceholderEdit");
    type("\\根式");
    check("CandidateOpen");
    key("Enter");
    key("2");
    check("PlaceholderEdit");
    type("123");
    key("Tab");
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("b");
    type("y");
    key("Tab");
    check("Idle");
    expect(view.state.doc.toString()).toBe("\\frac{\\sqrt{123}}{y}");
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it("restores outer Tab navigation after dismissing a nested query", () => {
    const { view, type, key, check } = editor();
    type("\\分数");
    key("Enter");
    key("2");
    type("\\f");
    key("Escape");
    check("PlaceholderEdit");
    key("Tab");
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("b");
  });

  it("recovers after a missing compositionend on blur", () => {
    const { view, type, check } = editor();
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    view.contentDOM.dispatchEvent(new FocusEvent("blur"));
    type("\\f");
    check("CandidateOpen");
  });

  it("retries when compositionend precedes the editor's composing reset", async () => {
    const { view, type, check } = editor();
    const composing = vi.spyOn(view, "composing", "get").mockReturnValue(true);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    type("\\积分");
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await Promise.resolve();
    check("Idle");
    composing.mockReturnValue(false);
    await vi.waitFor(() => check("CandidateOpen"));
  });
});
