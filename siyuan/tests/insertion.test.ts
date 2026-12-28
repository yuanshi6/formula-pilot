import { describe, expect, it, vi } from "vitest";
import type { Protyle } from "siyuan";
import { getCurrentEditorRange, insertFormulaAtRange, isMathEditorTextarea } from "../src/insertion";

function fixture() {
  const root = document.createElement("div");
  const text = document.createTextNode("caret");
  root.append(text);
  document.body.append(root);
  const range = document.createRange();
  range.setStart(text, 2);
  range.collapse(true);
  const showRender = vi.fn();
  const toolbar = { range, showRender };
  const lute = {
    Md2BlockDOM: vi.fn((markdown: string) => `<div data-markdown="${markdown}"></div>`),
    BlockDOM2InlineBlockDOM: vi.fn(() => '<span data-inline="true"></span>'),
  };
  const inner = {
    disabled: false,
    element: root,
    toolbar,
    lute,
    wysiwyg: { element: root },
  };
  const insert = vi.fn((html: string, isBlock: boolean) => {
    if (isBlock) {
      root.insertAdjacentHTML("beforeend", '<div data-type="NodeMathBlock" data-node-id="math-new"></div>');
    } else {
      root.insertAdjacentHTML("beforeend", '<span data-type="inline-math"></span>');
    }
    return html;
  });
  const protyle = { protyle: inner, insert } as unknown as Protyle;
  return { root, range, toolbar, lute, protyle, insert, showRender };
}

describe("SiYuan formula insertion", () => {
  it("inserts a rendered inline formula through Lute and Protyle at the current range", () => {
    const fx = fixture();
    const result = insertFormulaAtRange(fx.protyle, "\\alpha", "inline", fx.range, true);
    expect(result?.kind).toBe("inline");
    expect(result?.element?.getAttribute("data-type")).toBe("inline-math");
    expect(fx.lute.Md2BlockDOM).toHaveBeenCalledWith("$\\alpha$");
    expect(fx.lute.BlockDOM2InlineBlockDOM).toHaveBeenCalledOnce();
    expect(fx.insert).toHaveBeenCalledWith("<span data-inline=\"true\"></span>", false, true);
    expect(fx.showRender).toHaveBeenCalledWith(fx.protyle.protyle, result?.element);
  });

  it("inserts a native math block and opens its source editor", () => {
    const fx = fixture();
    const result = insertFormulaAtRange(fx.protyle, "\\frac{1}{2}", "block", fx.range, true);
    expect(result?.element?.getAttribute("data-type")).toBe("NodeMathBlock");
    expect(fx.lute.Md2BlockDOM).toHaveBeenCalledWith("$$\n\\frac{1}{2}\n$$");
    expect(fx.insert).toHaveBeenCalledWith('<div data-markdown="$$\n\\frac{1}{2}\n$$"></div>', true, true);
    expect(fx.showRender).toHaveBeenCalledOnce();
  });

  it("fails closed for a detached or unrelated selection range", () => {
    const fx = fixture();
    const foreign = document.createElement("div");
    const text = document.createTextNode("outside");
    foreign.append(text);
    document.body.append(foreign);
    const wrongRange = document.createRange();
    wrongRange.setStart(text, 1);
    wrongRange.collapse(true);
    expect(insertFormulaAtRange(fx.protyle, "x", "inline", wrongRange)).toBeUndefined();
    expect(fx.insert).not.toHaveBeenCalled();
  });

  it("keeps the current range only when it belongs to the target Protyle", () => {
    const fx = fixture();
    expect(getCurrentEditorRange(fx.protyle)?.startContainer).toBe(fx.range.startContainer);
    const foreign = document.createElement("div");
    foreign.append(document.createTextNode("outside"));
    document.body.append(foreign);
    const selection = document.getSelection();
    const unrelated = document.createRange();
    unrelated.selectNodeContents(foreign);
    fx.toolbar.range = unrelated;
    selection?.removeAllRanges();
    selection?.addRange(unrelated);
    expect(getCurrentEditorRange(fx.protyle)).toBeUndefined();
  });
});

it("ignores disabled, closing and non-math mobile sheets", () => {
  const sheet = document.createElement("div");
  sheet.className = "editor-tool-sheet";
  sheet.innerHTML = '<div class="b3-dialog__header">公式</div><textarea class="editor-tool-sheet__text"></textarea>';
  document.body.append(sheet);
  try {
    const field = sheet.querySelector("textarea")!;
    expect(isMathEditorTextarea(field)).toBe(true);
    field.readOnly = true;
    expect(isMathEditorTextarea(field)).toBe(false);
    field.readOnly = false;
    sheet.dataset.dialogClosing = "true";
    expect(isMathEditorTextarea(field)).toBe(false);
    delete sheet.dataset.dialogClosing;
    sheet.firstElementChild!.textContent = "备注";
    expect(isMathEditorTextarea(field)).toBe(false);
  } finally {
    sheet.remove();
  }
});
