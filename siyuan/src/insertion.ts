import type { Protyle } from "siyuan";

export type FormulaInsertionKind = "inline" | "block";

export interface InsertedFormula {
  readonly element?: HTMLElement;
  readonly latex: string;
  readonly kind: FormulaInsertionKind;
}

const getFormulaNodes = (protyle: Protyle, kind: FormulaInsertionKind): HTMLElement[] => {
  const root = protyle.protyle.wysiwyg?.element;
  if (!root) return [];
  const selector = kind === "block" ? '[data-type="NodeMathBlock"]' : '[data-type~="inline-math"]';
  return Array.from(root.querySelectorAll<HTMLElement>(selector));
};

/** Insert Markdown-derived SiYuan math DOM through Protyle's current edit range. */
export function insertFormulaAtRange(
  protyle: Protyle,
  latex: string,
  kind: FormulaInsertionKind,
  range?: Range,
  openEditor = false,
): InsertedFormula | undefined {
  const inner = protyle.protyle;
  if (inner.disabled || !inner.toolbar || !inner.lute) return undefined;
  const editorRoot = inner.wysiwyg?.element;
  if (!editorRoot) return undefined;
  const insertionRange = range ?? inner.toolbar.range;
  if (!insertionRange || !insertionRange.startContainer.isConnected || !insertionRange.endContainer.isConnected ||
      !editorRoot.contains(insertionRange.startContainer) || !editorRoot.contains(insertionRange.endContainer)) {
    return undefined;
  }
  inner.toolbar.range = insertionRange.cloneRange();

  const previousNodes = new Set(getFormulaNodes(protyle, kind));
  const markdown = kind === "block" ? `$$\n${latex}\n$$` : `$${latex}$`;
  let html = inner.lute.Md2BlockDOM(markdown);
  if (kind === "inline") html = inner.lute.BlockDOM2InlineBlockDOM(html);
  protyle.insert(html, kind === "block", true);

  const nodes = getFormulaNodes(protyle, kind);
  const inserted = nodes.slice().reverse().find((element) => !previousNodes.has(element));
  if (openEditor && inserted && inner.toolbar) {
    inner.toolbar.showRender(inner, inserted);
  }
  return { element: inserted, latex, kind };
}

export function getCurrentEditorRange(protyle: Protyle): Range | undefined {
  const editorRoot = protyle.protyle.wysiwyg?.element;
  if (!editorRoot) return undefined;
  const toolbarRange = protyle.protyle.toolbar?.range;
  if (toolbarRange?.startContainer.isConnected && toolbarRange.endContainer.isConnected &&
      editorRoot.contains(toolbarRange.startContainer) && editorRoot.contains(toolbarRange.endContainer)) {
    return toolbarRange.cloneRange();
  }
  const selection = protyle.protyle.element.ownerDocument.getSelection();
  if (!selection?.rangeCount) return undefined;
  const range = selection.getRangeAt(0);
  if (!editorRoot.contains(range.startContainer) || !editorRoot.contains(range.endContainer)) return undefined;
  return range.cloneRange();
}

export function findOpenMathTextarea(documentRef: Document = document): HTMLTextAreaElement | undefined {
  const utilities = Array.from(documentRef.querySelectorAll<HTMLElement>(".protyle-util:not(.fn__none)"));
  for (const util of utilities) {
    const textarea = util.querySelector<HTMLTextAreaElement>("textarea.b3-text-field");
    if (!textarea) continue;
    const title = util.querySelector<HTMLElement>(".block__icons .resize__move")?.textContent?.trim();
    const languages = (documentRef.defaultView as (Window & { siyuan?: { languages?: Record<string, string> } }) | null)
      ?.siyuan?.languages;
    if (title === languages?.math || title === languages?.["inline-math"] || title === "公式" || title === "行内公式") {
      return textarea;
    }
  }
  return undefined;
}
