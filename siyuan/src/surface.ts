import { generateBasicFormula, generateDefaultStructuredFormula, generateStructuredFormula } from "../../src/core/templates";
import type {
  CandidateDefinition,
  FunctionCandidateDefinition,
  GuidedMode,
  ParameterValues,
  ValidationIssue,
} from "../../src/core/types";

const PAGE_SIZE = 7;

export interface SurfaceCallbacks {
  onSearch(query: string): void;
  onCandidateHover(index: number): void;
  onCandidateSelect(index: number): void;
  onMoveSelection(direction: -1 | 1): void;
  onPage(direction: -1 | 1): void;
  onEscape(): void;
  onModeSelect(mode: GuidedMode): void;
  onGuidedChange(id: string, value: string): void;
  onGuidedSubmit(): void;
  onGuidedDirect(): void;
  onGuidedCancel(): void;
}

export interface CandidateSurfaceState {
  readonly candidates: readonly CandidateDefinition[];
  readonly selectedIndex: number;
  readonly query: string;
  readonly searchable: boolean;
  readonly anchor?: DOMRect;
}

export interface GuidedSurfaceState {
  readonly candidate: FunctionCandidateDefinition;
  readonly values: ParameterValues;
  readonly issues: readonly ValidationIssue[];
  readonly anchor?: DOMRect;
}

const katexRenderer = (): undefined | { renderToString(latex: string, options: Record<string, unknown>): string } => {
  const globalWindow = window as Window & {
    katex?: { renderToString(latex: string, options: Record<string, unknown>): string };
  };
  return globalWindow.katex;
};

export class FormulaPilotSurface {
  private readonly root: HTMLDivElement;
  private readonly doc: Document;
  private lastAnchor?: DOMRect;
  private searchInput?: HTMLInputElement;
  private selectedIndex = 0;
  private currentPage = 0;
  private pageCount = 0;
  private modeView = false;
  private formCandidate?: FunctionCandidateDefinition;
  private controls = new Map<string, HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>();
  private errorNodes = new Map<string, HTMLDivElement>();
  private previewNode?: HTMLElement;
  private formulaNode?: HTMLElement;
  private showPreview = true;
  private numberShortcuts = true;

  constructor(private readonly callbacks: SurfaceCallbacks) {
    this.doc = document;
    this.root = this.doc.createElement("div");
    this.root.className = "formula-pilot-surface is-hidden";
    this.root.dataset.formulaPilotSurface = "true";
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-label", "公式领航员");
    this.root.addEventListener("keydown", this.handleKeydown);
    this.doc.defaultView?.addEventListener("resize", this.onViewportChange);
    this.doc.defaultView?.visualViewport?.addEventListener("resize", this.onViewportChange);
    this.doc.defaultView?.visualViewport?.addEventListener("scroll", this.onViewportChange);
    let lastWheel = -Infinity;
    this.root.addEventListener("wheel", (event) => {
      if (!this.root.classList.contains("is-list") || this.root.scrollHeight > this.root.clientHeight || !event.deltaY) return;
      event.preventDefault();
      if (event.timeStamp - lastWheel < 100) return;
      lastWheel = event.timeStamp;
      this.callbacks.onPage(event.deltaY > 0 ? 1 : -1);
    }, { passive: false });
    this.doc.body.append(this.root);
  }

  setPreferences(options: { showPreview: boolean; numberShortcuts: boolean }): void {
    this.showPreview = options.showPreview;
    this.numberShortcuts = options.numberShortcuts;
  }

  contains(target: EventTarget | null): boolean {
    return target instanceof this.doc.defaultView!.Node && this.root.contains(target);
  }

  isVisible(): boolean {
    return !this.root.classList.contains("is-hidden");
  }

  hide(): void {
    this.root.className = "formula-pilot-surface is-hidden";
    this.root.replaceChildren();
    this.searchInput = undefined;
    this.controls.clear();
    this.errorNodes.clear();
    this.previewNode = undefined;
    this.formulaNode = undefined;
    this.formCandidate = undefined;
    this.modeView = false;
  }

  destroy(): void {
    this.root.removeEventListener("keydown", this.handleKeydown);
    this.doc.defaultView?.removeEventListener("resize", this.onViewportChange);
    this.doc.defaultView?.visualViewport?.removeEventListener("resize", this.onViewportChange);
    this.doc.defaultView?.visualViewport?.removeEventListener("scroll", this.onViewportChange);
    this.root.remove();
  }

  private onViewportChange = (): void => {
    if (!this.isVisible()) return;
    this.position(this.lastAnchor);
  };

  renderCandidates(state: CandidateSurfaceState): void {
    // Keep the cursor when a filtered list replaces the search input.
    const caret = this.searchInput?.selectionStart ?? state.query.length;
    this.root.className = "formula-pilot-surface is-list";
    this.root.replaceChildren();
    this.searchInput = undefined;
    this.formCandidate = undefined;
    this.modeView = false;
    this.selectedIndex = Math.min(Math.max(0, state.selectedIndex), Math.max(0, state.candidates.length - 1));
    this.currentPage = Math.floor(this.selectedIndex / PAGE_SIZE);
    this.pageCount = Math.max(1, Math.ceil(state.candidates.length / PAGE_SIZE));

    const header = this.element("div", "formula-pilot-header");
    const title = this.element("strong", "formula-pilot-title");
    title.textContent = "公式领航员";
    const subtitle = this.element("span", "formula-pilot-subtitle");
    subtitle.textContent = "LaTeX 候选 · 中文 / 拼音 / 英文";
    header.append(title, subtitle);


    if (state.searchable) {
      const search = this.doc.createElement("input");
      search.className = "formula-pilot-search b3-text-field";
      search.type = "search";
      search.autocomplete = "off";
      search.spellcheck = false;
      search.placeholder = "搜索：分数、fenshu、frac…";
      search.setAttribute("aria-label", "搜索公式");
      search.value = state.query;
      // Never replace an input node while its IME still owns the text.
      let composing = false;
      search.addEventListener("compositionstart", () => { composing = true; });
      search.addEventListener("compositionend", () => {
        composing = false;
        queueMicrotask(() => {
          if (this.searchInput === search) this.callbacks.onSearch(search.value);
        });
      });
      search.addEventListener("input", (event) => {
        if (composing || (event as InputEvent).isComposing) return;
        this.callbacks.onSearch(search.value);
      });
      this.searchInput = search;
    }

    const shell = this.element("div", "formula-pilot-list-shell");
    const list = this.element("div", "formula-pilot-list");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "公式候选");
    const start = this.currentPage * PAGE_SIZE;
    const visible = state.candidates.slice(start, start + PAGE_SIZE);
    if (visible.length === 0) {
      const empty = this.element("div", "formula-pilot-empty");
      empty.textContent = "没有匹配项，请换个词继续搜索。";
      list.append(empty);
    }
    visible.forEach((candidate, localIndex) => {
      const absoluteIndex = start + localIndex;
      const row = this.element("button", `formula-pilot-row${absoluteIndex === this.selectedIndex ? " is-selected" : ""}`);
      row.type = "button";
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(absoluteIndex === this.selectedIndex));
      row.addEventListener("pointerenter", () => this.callbacks.onCandidateHover(absoluteIndex));
      row.addEventListener("pointerdown", (event) => event.preventDefault());
      row.addEventListener("click", () => this.callbacks.onCandidateSelect(absoluteIndex));
      const key = this.element("span", "formula-pilot-key");
      key.textContent = String(localIndex + 1);
      const identity = this.element("span", "formula-pilot-identity");
      const name = this.element("span", "formula-pilot-name");
      name.textContent = candidate.chineseName;
      const command = this.element("code", "formula-pilot-command");
      command.textContent = `\\${candidate.canonicalTrigger}`;
      identity.append(name, command);
      const detail = this.element("span", "formula-pilot-detail");
      detail.textContent = `${candidate.category} · ${candidate.type === "function" ? "模板" : candidate.type === "command" ? "命令" : "符号"}`;
      row.append(key, identity, detail);
      list.append(row);
    });

    const preview = this.element("div", "formula-pilot-preview");
    if (state.candidates.length > 0) {
      const candidate = state.candidates[this.selectedIndex];
      if (candidate) this.renderCandidatePreview(preview, candidate);
    }
    shell.append(list, preview);

    const footer = this.element("div", "formula-pilot-footer");
    const range = this.element("span", "formula-pilot-range");
    range.textContent = state.candidates.length === 0
      ? "0 / 0"
      : `${start + 1}–${Math.min(start + PAGE_SIZE, state.candidates.length)} / ${state.candidates.length}`;
    const pager = this.element("div", "formula-pilot-pager");
    pager.append(this.pageButton("上一页", -1), this.pageButton("下一页", 1));
    footer.append(range, pager);
    const help = this.element("div", "formula-pilot-help");
    help.textContent = "↑↓ 选择 · Enter 插入 · Esc 关闭 · Tab / 数字快捷键";

    this.root.append(header);
    if (this.searchInput) this.root.append(this.searchInput);
    this.root.append(shell, footer, help);
    this.position(state.anchor);
    if (state.searchable) {
      const activeSearch = this.searchInput;
      activeSearch?.focus({ preventScroll: true });
      activeSearch?.setSelectionRange(caret, caret);
    }
  }

  renderMode(candidate: FunctionCandidateDefinition, anchor?: DOMRect): void {
    this.root.className = "formula-pilot-surface is-mode";
    this.root.replaceChildren();
    this.searchInput = undefined;
    this.formCandidate = candidate;
    this.modeView = true;
    const heading = this.element("div", "formula-pilot-header");
    const title = this.element("strong", "formula-pilot-title");
    title.textContent = candidate.chineseName;
    const subtitle = this.element("span", "formula-pilot-subtitle");
    subtitle.textContent = candidate.description;
    heading.append(title, subtitle);
    const body = this.element("div", "formula-pilot-mode-body");
    body.append(
      this.modeButton("1", "引导填写", "先填写参数，并检查生成预览。", "guided"),
      this.modeButton("2", "直接占位", "插入模板并按 Tab 逐项填写。", "direct"),
    );
    const help = this.element("div", "formula-pilot-help");
    help.textContent = "1 / 2 选择 · Enter 确认 · Esc 返回";
    this.root.append(heading, body, help);
    body.querySelector("button")?.focus({preventScroll:true});
    this.position(anchor);
  }

  renderGuidedForm(state: GuidedSurfaceState): void {
    this.root.className = "formula-pilot-surface is-form";
    this.root.replaceChildren();
    this.searchInput = undefined;
    this.modeView = false;
    this.formCandidate = state.candidate;
    this.controls.clear();
    this.errorNodes.clear();
    const header = this.element("div", "formula-pilot-header");
    const title = this.element("strong", "formula-pilot-title");
    title.textContent = state.candidate.chineseName;
    const subtitle = this.element("span", "formula-pilot-subtitle");
    subtitle.textContent = state.candidate.description;
    const direct = this.element("button", "formula-pilot-small-button");
    direct.type = "button";
    direct.textContent = "直接占位";
    direct.addEventListener("click", () => this.callbacks.onGuidedDirect());
    header.append(title, subtitle, direct);

    const body = this.element("div", "formula-pilot-form-body");
    for (const parameter of state.candidate.parameters) {
      const field = this.element("label", "formula-pilot-field");
      const label = this.element("span", "formula-pilot-field-label");
      label.textContent = parameter.label;
      let control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      if (parameter.input === "enum") {
        const select = this.doc.createElement("select");
        select.className = "b3-select formula-pilot-control";
        for (const option of parameter.options ?? []) {
          const node = this.doc.createElement("option");
          node.value = option.value;
          node.textContent = option.label;
          select.append(node);
        }
        control = select;
      } else if (parameter.input === "multiline-text") {
        const textarea = this.doc.createElement("textarea");
        textarea.className = "b3-text-field formula-pilot-control formula-pilot-multiline";
        textarea.rows = 3;
        control = textarea;
      } else {
        const input = this.doc.createElement("input");
        input.className = "b3-text-field formula-pilot-control";
        input.type = "text";
        input.autocomplete = "off";
        if (parameter.input === "positive-integer") input.inputMode = "numeric";
        control = input;
      }
      control.dataset.parameterId = parameter.id;
      control.value = state.values[parameter.id] ?? parameter.defaultValue;
      control.addEventListener("input", () => this.callbacks.onGuidedChange(parameter.id, control.value));
      control.addEventListener("change", () => this.callbacks.onGuidedChange(parameter.id, control.value));
      const error = this.element("div", "formula-pilot-field-error");
      error.id = `formula-pilot-error-${parameter.id}`;
      field.append(label, control, error);
      if (parameter.help) {
        const help = this.element("span", "formula-pilot-field-help");
        help.textContent = parameter.help;
        field.append(help);
      }
      body.append(field);
      this.controls.set(parameter.id, control);
      this.errorNodes.set(parameter.id, error);
    }

    const previewPanel = this.element("div", "formula-pilot-form-preview");
    const previewTitle = this.element("div", "formula-pilot-preview-title");
    previewTitle.textContent = "公式预览";
    this.previewNode = this.element("div", "formula-pilot-katex");
    this.formulaNode = this.element("code", "formula-pilot-latex");
    previewPanel.append(previewTitle, this.previewNode, this.formulaNode);
    const actions = this.element("div", "formula-pilot-form-actions");
    const cancel = this.element("button", "formula-pilot-secondary-button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => this.callbacks.onGuidedCancel());
    const submit = this.element("button", "formula-pilot-primary-button");
    submit.type = "button";
    submit.textContent = "插入公式";
    submit.addEventListener("click", () => this.callbacks.onGuidedSubmit());
    actions.append(cancel, submit);
    const help = this.element("div", "formula-pilot-help");
    help.textContent = "Enter 下一项 · Ctrl/⌘+Enter 提交 · Esc 取消";
    this.root.append(header, body, previewPanel, actions, help);
    this.updateGuidedForm(state);
    this.position(state.anchor);
    const first = this.controls.values().next().value;
    first?.focus({ preventScroll: true });
    if (first instanceof HTMLInputElement) first.select();
  }

  updateGuidedForm(state: GuidedSurfaceState): void {
    const issueByParameter = new Map(state.issues.map((issue) => [issue.parameterId, issue.message]));
    for (const [id, errorNode] of this.errorNodes) {
      const message = issueByParameter.get(id) ?? "";
      errorNode.textContent = message;
      errorNode.classList.toggle("is-visible", !!message);
      this.controls.get(id)?.setAttribute("aria-invalid", String(!!message));
    }
    const formula = generateStructuredFormula(state.candidate, state.values).latex;
    if (this.formulaNode) this.formulaNode.textContent = formula;
    if (this.previewNode && this.showPreview) this.paintKatex(this.previewNode, formula, true);
  }

  private renderCandidatePreview(container: HTMLElement, candidate: CandidateDefinition): void {
    const title = this.element("div", "formula-pilot-preview-title");
    title.textContent = candidate.chineseName;
    const formula = candidate.type === "function"
      ? generateDefaultStructuredFormula(candidate).latex
      : generateBasicFormula(candidate).latex;
    const katex = this.element("div", "formula-pilot-katex");
    if (this.showPreview) this.paintKatex(katex, formula, true);
    const code = this.element("code", "formula-pilot-latex");
    code.textContent = formula;
    const description = this.element("p", "formula-pilot-preview-description");
    description.textContent = candidate.description;
    container.append(title, katex, code, description);
  }

  private paintKatex(container: HTMLElement, formula: string, displayMode: boolean): void {
    const renderer = katexRenderer();
    if (!renderer) {
      container.textContent = formula;
      return;
    }
    try {
      container.innerHTML = renderer.renderToString(formula, {
        throwOnError: false,
        displayMode,
        strict: "ignore",
        trust: false,
      });
    } catch {
      container.textContent = formula;
    }
  }

  private modeButton(key: string, labelText: string, descriptionText: string, mode: GuidedMode): HTMLButtonElement {
    const row = this.element("button", "formula-pilot-mode-row") as HTMLButtonElement;
    row.type = "button";
    const keyCap = this.element("span", "formula-pilot-key");
    keyCap.textContent = key;
    const content = this.element("span", "formula-pilot-mode-content");
    const label = this.element("strong", "formula-pilot-mode-label");
    label.textContent = labelText;
    const description = this.element("span", "formula-pilot-mode-description");
    description.textContent = descriptionText;
    content.append(label, description);
    row.append(keyCap, content);
    row.addEventListener("click", () => this.callbacks.onModeSelect(mode));
    return row;
  }

  private pageButton(label: string, direction: -1 | 1): HTMLButtonElement {
    const button = this.element("button", "formula-pilot-page-button") as HTMLButtonElement;
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => this.callbacks.onPage(direction));
    return button;
  }

  private handleKeydown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.callbacks.onEscape();
      return;
    }
    if (this.modeView) {
      if (event.key === "1" || event.key === "2") {
        event.preventDefault();
        this.callbacks.onModeSelect(event.key === "1" ? "guided" : "direct");
      } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        const buttons = this.root.querySelectorAll<HTMLButtonElement>(".formula-pilot-mode-row");
        buttons[this.doc.activeElement === buttons[0] ? 1 : 0]?.focus();
      } else if (event.key === "Enter") {
        event.preventDefault();
        const buttons = this.root.querySelectorAll(".formula-pilot-mode-row");
        this.callbacks.onModeSelect(this.doc.activeElement === buttons[1] ? "direct" : "guided");
      }
      return;
    }
    if (this.formCandidate) {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey || event.target instanceof HTMLInputElement)) {
        event.preventDefault();
        const fields = Array.from(this.controls.values());
        const index = fields.findIndex((field) => field === event.target);
        const next = fields[index + 1];
        if (index >= 0 && next && !event.ctrlKey && !event.metaKey) {
          next.focus();
          if (next instanceof HTMLInputElement) next.select();
        } else {
          this.callbacks.onGuidedSubmit();
        }
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      this.callbacks.onMoveSelection(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "PageDown" || event.key === "PageUp") {
      event.preventDefault();
      this.callbacks.onPage(event.key === "PageDown" ? 1 : -1);
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      this.callbacks.onCandidateSelect(this.selectedIndex);
    } else if (this.numberShortcuts && /^[1-7]$/.test(event.key) && event.target !== this.searchInput) {
      const index = this.currentPage * PAGE_SIZE + Number(event.key) - 1;
      if (index < this.pageCount * PAGE_SIZE) {
        event.preventDefault();
        this.callbacks.onCandidateSelect(index);
      }
    }
  };

  private element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
    const element = this.doc.createElement(tag);
    element.className = className;
    return element;
  }

  private position(anchor?: DOMRect): void {
    this.lastAnchor = anchor;
    const margin = 10;
    const windowRef = this.doc.defaultView;
    const visualViewport = windowRef?.visualViewport;
    const viewportWidth = visualViewport?.width || this.doc.documentElement.clientWidth || windowRef?.innerWidth || 0;
    const viewportHeight = visualViewport?.height || this.doc.documentElement.clientHeight || windowRef?.innerHeight || 0;
    const viewportLeft = visualViewport?.offsetLeft || 0;
    const viewportTop = visualViewport?.offsetTop || 0;
    const width = Math.max(0, Math.min(680, viewportWidth - margin * 2));
    const height = Math.max(0, Math.min(this.root.scrollHeight || 430, viewportHeight - margin * 2));
    const left = anchor
      ? Math.min(Math.max(viewportLeft + margin, anchor.left), Math.max(viewportLeft + margin, viewportLeft + viewportWidth - width - margin))
      : viewportLeft + Math.max(margin, (viewportWidth - width) / 2);
    const below = (anchor?.bottom ?? viewportTop + viewportHeight / 2) + 8;
    const visibleBottom = viewportTop + viewportHeight - margin;
    const preferredTop = below + height <= visibleBottom
      ? below
      : (anchor?.top ?? viewportTop + viewportHeight / 2) - height - 8;
    const top = Math.max(viewportTop + margin, Math.min(preferredTop, visibleBottom - height));
    this.root.style.setProperty("--formula-pilot-left", `${Math.round(left)}px`);
    this.root.style.setProperty("--formula-pilot-top", `${Math.round(top)}px`);
    this.root.style.setProperty("--formula-pilot-width", `${Math.round(width)}px`);
    this.root.style.setProperty("--formula-pilot-max-height", `${Math.max(0, Math.round(visibleBottom - top))}px`);
  }
}
