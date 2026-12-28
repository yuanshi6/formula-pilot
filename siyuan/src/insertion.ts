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

type SiYuanWindow = Window & {
  siyuan?: {
    languages?: Record<string, string>;
    dialogs?: Array<{ element?: HTMLElement }>;
  };
};

const isMathTitle = (title: string | undefined, languages?: Record<string, string>): boolean =>
  !!title && (title === languages?.math || title === languages?.["inline-math"] ||
    title === "公式" || title === "行内公式");

/** Recognize both the desktop source editor and SiYuan's native mobile math sheets. */
export function isMathEditorTextarea(textarea: HTMLTextAreaElement): boolean {
  if (!textarea.isConnected || textarea.disabled || textarea.readOnly || textarea.closest("[inert], .fn__none")) return false;
  const windowRef = textarea.ownerDocument.defaultView as SiYuanWindow | null;
  const languages = windowRef?.siyuan?.languages;
  const util = textarea.closest<HTMLElement>(".protyle-util");
  if (util && !util.classList.contains("fn__none")) {
    const title = util.querySelector<HTMLElement>(".block__icons .resize__move")?.textContent?.trim();
    if (isMathTitle(title, languages)) return true;
  }

  // Mobile inline-math sheets have only `.editor-tool-sheet__text`; block sheets
  // add `.editor-tool-sheet__source`. The localized dialog title is the shared
  // discriminator, so neither variant depends on the optional source class.
  const sheet = textarea.closest<HTMLElement>(".editor-tool-sheet");
  if (!sheet || !textarea.matches(".editor-tool-sheet__text") || sheet.dataset.dialogClosing === "true") return false;
  const title = sheet.querySelector<HTMLElement>(".b3-dialog__header")?.textContent?.trim();
  return isMathTitle(title, languages);
}

/** Find a live native math editor, preferring the focused textarea. When a
 * Protyle root is supplied, accept its desktop editor or the topmost mobile
 * sheet opened by its render editor. */
export function findOpenMathTextarea(
  documentRef: Document = document,
  editorRoot?: HTMLElement,
): HTMLTextAreaElement | undefined {
  const candidates = Array.from(documentRef.querySelectorAll<HTMLTextAreaElement>(
    ".protyle-util:not(.fn__none) textarea, .editor-tool-sheet textarea.editor-tool-sheet__text",
  )).filter(isMathEditorTextarea);
  const windowRef = documentRef.defaultView as SiYuanWindow | null;
  const dialogs = windowRef?.siyuan?.dialogs;
  const topDialog = dialogs?.[dialogs.length - 1]?.element;
  const belongsToRoot = (textarea: HTMLTextAreaElement): boolean => {
    if (!editorRoot) return true;
    if (editorRoot.contains(textarea)) return true;
    const sheet = textarea.closest<HTMLElement>(".editor-tool-sheet");
    return !!sheet && !!topDialog && topDialog.contains(sheet);
  };
  const owned = candidates.filter(belongsToRoot);
  const active = documentRef.activeElement;
  return owned.find((textarea) => textarea === active) ?? owned[0];
}
