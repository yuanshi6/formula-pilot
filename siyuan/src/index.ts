import { readStorage, mergePending } from "./storage";
import {
  DEFAULT_DATA,
  recordUsage,
} from "../../src/core/settings";
import type { FormulaPilotData, FormulaPilotPreferences } from "../../src/core/settings";
import {
  getCandidate,
  getDefaultParameterValues,
} from "../../src/core/catalog";
import {
  generateBasicFormula,
  generateStructuredFormula,
} from "../../src/core/templates";
import { validateParameters } from "../../src/core/validation";
import type {
  CandidateDefinition,
  FunctionCandidateDefinition,
  GeneratedFormula,
  GuidedMode,
  ParameterValues,
  UsageSnapshot,
} from "../../src/core/types";
import {
  Plugin,
  Setting,
  showMessage,
} from "siyuan";
import type { Protyle } from "siyuan";
import { findOpenMathTextarea, getCurrentEditorRange, insertFormulaAtRange } from "./insertion";
import type { FormulaInsertionKind } from "./insertion";
import { NativeMathCompletion } from "./math-completion";
import type { MathCompletionTarget } from "./math-completion";
import { searchCandidates } from "./query";
import { FormulaPilotSurface } from "./surface";
import type { CandidateSurfaceState, SurfaceCallbacks } from "./surface";

const STORAGE_NAME = "formula-pilot-data";
const COMMANDS = ["openFormulaPilot", "insertInlineFormula", "insertFormulaBlock", "insertGuidedFraction"] as const;

type InsertTarget =
  | { readonly kind: "editor"; readonly protyle: Protyle; readonly range?: Range }
  | { readonly kind: "math"; readonly completion: MathCompletionTarget };

type SurfaceMode = "hidden" | "picker" | "mode" | "form";

const isFunctionCandidate = (candidate: CandidateDefinition): candidate is FunctionCandidateDefinition =>
  candidate.type === "function";

export default class FormulaPilotSiYuanPlugin extends Plugin {
  private pluginData: FormulaPilotData = structuredClone(DEFAULT_DATA);
  private canPersist = true;
  private baseline = DEFAULT_DATA;
  private storageQueue = Promise.resolve();

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const result = this.storageQueue.then(operation);
    this.storageQueue = result.catch(() => {});
    return result;
  }
  private saveTimer?: number;
  private surface?: FormulaPilotSurface;
  private mathCompletion?: NativeMathCompletion;
  private surfaceMode: SurfaceMode = "hidden";
  private pendingTarget?: InsertTarget;
  private pickerQuery = "";
  private pickerCandidates: readonly CandidateDefinition[] = [];
  private selectedIndex = 0;
  private modeCandidate?: FunctionCandidateDefinition;
  private guidedCandidate?: FunctionCandidateDefinition;
  private guidedValues: ParameterValues = {};
  private guidedIssues: ReturnType<typeof validateParameters> = [];
  private outputKind: FormulaInsertionKind = "inline";
  private pendingListKind: "picker" | "math" | "direct" = "picker";

  override async onload(): Promise<void> {
    const loaded = readStorage(await this.loadData(STORAGE_NAME));
    this.baseline = this.pluginData = loaded.data;
    this.canPersist = loaded.canPersist;
    this.surface = new FormulaPilotSurface(this.makeSurfaceCallbacks());
    this.surface.setPreferences({
      showPreview: this.pluginData.preferences.showPreview,
      numberShortcuts: this.pluginData.preferences.enableNumberShortcuts,
    });
    this.mathCompletion = new NativeMathCompletion(this.surface, {
      getUsage: () => this.getUsageSnapshot(),
      getPreferences: () => this.pluginData.preferences,
      onCandidateSelected: (target, candidate) => {
        this.pendingTarget = { kind: "math", completion: target };
        this.pendingListKind = "math";
        this.chooseCandidate(candidate);
      },
      onCandidateInserted: (candidate) => this.recordInsertion(candidate.stableId),
    });
    this.mathCompletion.start(document);
    document.addEventListener("pointerdown", this.onOutside, true);
    this.eventBus.on("switch-protyle", this.onSwitch);
    this.setupCommands();
    this.setupSlashCommands();
    this.setupSettings();
  }

  private onSwitch = (): void => this.closeSurface();

  private onOutside = (event: PointerEvent): void => {
    if (this.surface?.isVisible() && !this.surface.contains(event.target)) this.closeSurface();
  };

  override onunload(): Promise<void> {
    document.removeEventListener("pointerdown", this.onOutside, true);
    this.eventBus.off("switch-protyle", this.onSwitch);
    this.mathCompletion?.destroy(document);
    this.surface?.destroy();
    this.mathCompletion = undefined;
    this.surface = undefined;
    this.pendingTarget = undefined;
    return this.flushSave();
  }

  override async onDataChanged(): Promise<void> {
    await this.enqueue(async () => {
      const loaded = readStorage(await this.loadData(STORAGE_NAME));
      this.pluginData = loaded.canPersist && this.canPersist
        ? mergePending(this.baseline, this.pluginData, loaded.data)
        : loaded.data;
      this.baseline = loaded.data;
      this.canPersist = loaded.canPersist;
      this.surface?.setPreferences({
        showPreview: this.pluginData.preferences.showPreview,
        numberShortcuts: this.pluginData.preferences.enableNumberShortcuts,
      });
      // A sync notification must not discard a form being edited.
    });
  }

  private makeSurfaceCallbacks(): SurfaceCallbacks {
    return {
      onSearch: (query) => this.updatePickerQuery(query),
      onCandidateHover: (index) => {
        this.selectedIndex = index;
      },
      onCandidateSelect: (index) => this.selectSurfaceCandidate(index),
      onMoveSelection: (direction) => this.moveSurfaceSelection(direction),
      onPage: (direction) => this.changeSurfacePage(direction),
      onEscape: () => this.escapeSurface(),
      onModeSelect: (mode) => this.selectMode(mode),
      onGuidedChange: (id, value) => this.updateGuidedValue(id, value),
      onGuidedSubmit: () => this.submitGuided(),
      onGuidedDirect: () => this.insertDirectFunction(),
      onGuidedCancel: () => this.cancelGuided(),
    };
  }

  private setupCommands(): void {
    this.addCommand({
      langKey: "openFormulaPilot",
      editorCallback: (editor) => this.openPicker({
        kind: "editor",
        protyle: editor.getInstance(),
        range: getCurrentEditorRange(editor.getInstance()),
      }),
    });
    this.addCommand({
      langKey: "insertInlineFormula",
      editorCallback: (editor) => this.insertBlankFormula({
        kind: "editor",
        protyle: editor.getInstance(),
        range: getCurrentEditorRange(editor.getInstance()),
      }, "inline"),
    });
    this.addCommand({
      langKey: "insertFormulaBlock",
      editorCallback: (editor) => this.insertBlankFormula({
        kind: "editor",
        protyle: editor.getInstance(),
        range: getCurrentEditorRange(editor.getInstance()),
      }, "block"),
    });
    this.addCommand({
      langKey: "insertGuidedFraction",
      editorCallback: (editor) => this.openCandidate(
        { kind: "editor", protyle: editor.getInstance(), range: getCurrentEditorRange(editor.getInstance()) },
        getCandidate("fraction.guided"),
      ),
    });
  }

  private setupSlashCommands(): void {
    const register = (id: string, filters: string[], title: string, callback: (protyle: Protyle) => void) => ({
      id,
      filter: filters,
      html: `<div class="b3-list-item__first"><span class="b3-list-item__text">${title}</span><span class="b3-list-item__meta">Formula Pilot</span></div>`,
      callback: (protyle: Protyle) => callback(protyle),
    });
    const open = (protyle: Protyle) => this.openPicker({
      kind: "editor",
      protyle,
      range: getCurrentEditorRange(protyle),
    });
    const openCandidate = (stableId: string) => (protyle: Protyle) => this.openCandidate({
      kind: "editor",
      protyle,
      range: getCurrentEditorRange(protyle),
    }, getCandidate(stableId));
    this.protyleSlash = [
      register("formula-pilot-picker", ["公式", "formula", "latex", "gongshi", "gsh"], "公式领航员", open),
      register("formula-pilot-inline", ["行内公式", "inline formula", "inline math", "hangjigongshi", "hjgs"], "插入行内公式", (protyle) => {
        this.insertBlankFormula({ kind: "editor", protyle, range: getCurrentEditorRange(protyle) }, "inline");
      }),
      register("formula-pilot-block", ["公式块", "数学公式块", "math block", "formula block", "shuxuegongshikuai", "sxgsk"], "插入公式块", (protyle) => {
        this.insertBlankFormula({ kind: "editor", protyle, range: getCurrentEditorRange(protyle) }, "block");
      }),
      register("formula-pilot-fraction", ["分数", "fraction", "frac", "fenshu", "fenshumoban"], "分数模板", openCandidate("fraction.guided")),
      register("formula-pilot-root", ["根式", "根号", "root", "sqrt", "genshi", "genhao"], "根式模板", openCandidate("root.guided")),
      register("formula-pilot-sum", ["求和", "summation", "sum", "qiuhe"], "求和模板", openCandidate("summation.guided")),
      register("formula-pilot-integral", ["积分", "integral", "int", "jifen"], "积分模板", openCandidate("integral.definite")),
      register("formula-pilot-limit", ["极限", "limit", "lim", "jixian"], "极限模板", openCandidate("limit.general")),
      register("formula-pilot-matrix", ["矩阵", "matrix", "juzhen"], "矩阵模板", openCandidate("matrix.2x2")),
      register("formula-pilot-piecewise", ["分段函数", "piecewise", "cases", "fenduanhanshu"], "分段函数模板", openCandidate("piecewise.2")),
    ];
  }

  private setupSettings(): void {
    const setting = new Setting({ width: "min(520px, 94vw)" });
    this.setting = setting;
    const addCheckbox = (key: keyof Pick<FormulaPilotPreferences, "showPreview" | "enableNumberShortcuts" | "trackUsage">, title: string) => {
      setting.addItem({
        title,
        createActionElement: () => {
          const input = document.createElement("input");
          input.type = "checkbox";
          input.className = "b3-switch";
          input.checked = this.pluginData.preferences[key];
          input.addEventListener("change", () => this.updatePreferences({ [key]: input.checked }));
          return input;
        },
      });
    };
    addCheckbox("showPreview", this.text("settingPreview", "显示公式预览"));
    addCheckbox("enableNumberShortcuts", this.text("settingNumbers", "启用数字快捷键"));
    addCheckbox("trackUsage", this.text("settingHistory", "记录常用候选"));
    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.className = "b3-button b3-button--outline";
    clearButton.textContent = this.text("clearHistory", "清除使用历史");
    clearButton.addEventListener("click", () => void this.clearUsageHistory());
    setting.addItem({ title: this.text("clearHistory", "清除使用历史"), actionElement: clearButton });
  }

  private openPicker(target: InsertTarget): void {
    this.mathCompletion?.hide();
    this.pendingTarget = target;
    this.pendingListKind = "picker";
    this.outputKind = "inline";
    this.pickerQuery = "";
    this.pickerCandidates = searchCandidates("", this.getUsageSnapshot());
    this.selectedIndex = 0;
    this.surfaceMode = "picker";
    this.renderPicker();
  }

  private openCandidate(target: InsertTarget, candidate: CandidateDefinition): void {
    this.pendingTarget = target;
    this.pendingListKind = "direct";
    this.outputKind = "inline";
    this.chooseCandidate(candidate);
  }

  private chooseCandidate(candidate: CandidateDefinition): void {
    if (isFunctionCandidate(candidate)) {
      this.modeCandidate = candidate;
      this.surfaceMode = "mode";
      this.surface?.renderMode(candidate, this.getTargetAnchor());
      return;
    }
    const formula = generateBasicFormula(candidate);
    this.insertGenerated(candidate, formula);
  }

  private selectMode(mode: GuidedMode): void {
    const candidate = this.modeCandidate;
    if (!candidate) return;
    this.recordMode(candidate.stableId, mode);
    this.modeCandidate = undefined;
    if (mode === "direct") {
      this.insertGenerated(candidate, generateStructuredFormula(candidate, getDefaultParameterValues(candidate), true));
      return;
    }
    this.guidedCandidate = candidate;
    this.guidedValues = getDefaultParameterValues(candidate);
    this.guidedIssues = validateParameters(candidate, this.guidedValues);
    this.surfaceMode = "form";
    this.surface?.renderGuidedForm({
      candidate,
      values: this.guidedValues,
      issues: this.guidedIssues,
      anchor: this.getTargetAnchor(),
    });
  }

  private updateGuidedValue(id: string, value: string): void {
    const candidate = this.guidedCandidate;
    if (!candidate) return;
    this.guidedValues = { ...this.guidedValues, [id]: value };
    this.guidedIssues = validateParameters(candidate, this.guidedValues);
    this.surface?.updateGuidedForm({ candidate, values: this.guidedValues, issues: this.guidedIssues });
  }

  private submitGuided(): void {
    const candidate = this.guidedCandidate;
    if (!candidate) return;
    this.guidedIssues = validateParameters(candidate, this.guidedValues);
    this.surface?.updateGuidedForm({ candidate, values: this.guidedValues, issues: this.guidedIssues });
    if (this.guidedIssues.length > 0) return;
    this.guidedCandidate = undefined;
    this.insertGenerated(candidate, generateStructuredFormula(candidate, this.guidedValues));
  }

  private insertDirectFunction(): void {
    const candidate = this.guidedCandidate;
    if (!candidate) return;
    this.guidedCandidate = undefined;
    this.recordMode(candidate.stableId, "direct");
    this.insertGenerated(candidate, generateStructuredFormula(candidate, getDefaultParameterValues(candidate), true));
  }

  private insertGenerated(candidate: CandidateDefinition, formula: GeneratedFormula, record = true): void {
    const target = this.pendingTarget;
    if (!target) return;
    if (target.kind === "math") {
      this.mathCompletion?.insertGenerated(target.completion, formula);
    } else {
      const previousSheet = document.querySelector(".editor-tool-sheet:not([data-dialog-closing=true])");
      const result = insertFormulaAtRange(target.protyle, formula.latex, this.outputKind, target.range, true);
      if (!result) {
        showMessage("公式没有插入：当前编辑位置已变化，请重新打开公式领航员。", 5000, "error");
        this.closeSurface();
        return;
      }
      if (formula.placeholders.length > 0) {
        const root = target.protyle.protyle.element;
        const textarea = findOpenMathTextarea(document, root);
        if (textarea && !previousSheet?.contains(textarea)) {
          window.setTimeout(() => {
            if (findOpenMathTextarea(document, root) === textarea) {
              this.mathCompletion?.setPlaceholderSession(textarea, formula, 0);
            }
          }, 0);
        }
      }
    }
    if (record) this.recordInsertion(candidate.stableId);
    this.pendingTarget = undefined;
    this.surfaceMode = "hidden";
    this.surface?.hide();
  }

  private insertBlankFormula(target: InsertTarget, kind: FormulaInsertionKind): void {
    this.pendingTarget = target;
    this.outputKind = kind;
    const formula: GeneratedFormula = {
      latex: "\\square",
      placeholders: [{ id: "formula", from: 0, to: "\\square".length }],
      cursorEnd: "\\square".length,
    };
    const candidate = getCandidate("symbol.infty");
    this.insertGenerated(candidate, formula, false);
  }

  private renderPicker(): void {
    const state: CandidateSurfaceState = {
      candidates: this.pickerCandidates,
      selectedIndex: this.selectedIndex,
      query: this.pickerQuery,
      searchable: true,
      anchor: this.getTargetAnchor(),
    };
    this.surface?.renderCandidates(state);
  }

  private updatePickerQuery(query: string): void {
    if (this.surfaceMode !== "picker") return;
    this.pickerQuery = query;
    this.pickerCandidates = searchCandidates(query, this.getUsageSnapshot());
    this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, this.pickerCandidates.length - 1));
    this.renderPicker();
  }

  private selectSurfaceCandidate(index: number): void {
    const mathTarget = this.mathCompletion?.getActiveTarget();
    if (this.surfaceMode === "picker") {
      const candidate = this.pickerCandidates[index];
      if (!candidate) return;
      this.selectedIndex = index;
      this.chooseCandidate(candidate);
    } else if (this.surfaceMode === "hidden" && mathTarget) {
      this.mathCompletion?.selectSurfaceCandidate(index);
    }
  }

  private moveSurfaceSelection(direction: -1 | 1): void {
    if (this.surfaceMode === "picker") {
      if (this.pickerCandidates.length === 0) return;
      this.selectedIndex = (this.selectedIndex + direction + this.pickerCandidates.length) % this.pickerCandidates.length;
      this.renderPicker();
    } else if (this.surfaceMode === "hidden") {
      this.mathCompletion?.moveSelection(direction);
    }
  }

  private changeSurfacePage(direction: -1 | 1): void {
    if (this.surfaceMode === "picker") {
      const pageCount = Math.max(1, Math.ceil(this.pickerCandidates.length / 7));
      const page = Math.floor(this.selectedIndex / 7);
      const nextPage = Math.max(0, Math.min(pageCount - 1, page + direction));
      this.selectedIndex = Math.min(nextPage * 7, Math.max(0, this.pickerCandidates.length - 1));
      this.renderPicker();
    } else if (this.surfaceMode === "hidden") {
      this.mathCompletion?.changePage(direction);
    }
  }

  private escapeSurface(): void {
    if (this.pendingTarget?.kind === "math" && this.surfaceMode === "mode") {
      const textarea = this.pendingTarget.completion.textarea;
      this.closeSurface();
      if (textarea.isConnected) textarea.focus({ preventScroll: true });
      return;
    }
    if (this.surfaceMode === "form") {
      this.cancelGuided();
      return;
    }
    if (this.surfaceMode === "mode") {
      this.modeCandidate = undefined;
      if (this.pendingListKind === "picker" && this.pendingTarget) {
        this.surfaceMode = "picker";
        this.renderPicker();
      } else {
        this.closeSurface();
      }
      return;
    }
    this.closeSurface();
  }

  private cancelGuided(): void {
    const previous = this.guidedCandidate;
    this.guidedCandidate = undefined;
    if (previous && this.pendingTarget) {
      this.chooseCandidate(previous);
      return;
    }
    if (this.pendingListKind === "picker" && this.pendingTarget) {
      this.surfaceMode = "picker";
      this.renderPicker();
    } else {
      this.closeSurface();
    }
  }

  private closeSurface(): void {
    this.surfaceMode = "hidden";
    this.pendingTarget = undefined;
    this.modeCandidate = undefined;
    this.guidedCandidate = undefined;
    this.surface?.hide();
    this.mathCompletion?.hide();
  }

  private getTargetAnchor(): DOMRect | undefined {
    const target = this.pendingTarget;
    if (target?.kind === "math") return target.completion.textarea.getBoundingClientRect();
    if (target?.kind === "editor") {
      const range = target.range;
      try {
        return range?.getBoundingClientRect();
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  private getUsageSnapshot(): UsageSnapshot {
    return this.pluginData.preferences.trackUsage ? structuredClone(this.pluginData.usage) : {};
  }

  private getPreferences(): FormulaPilotPreferences {
    return this.pluginData.preferences;
  }

  private recordInsertion(stableId: string): void {
    if (!this.pluginData.preferences.trackUsage) return;
    this.pluginData = { ...this.pluginData, usage: recordUsage(this.pluginData.usage, stableId) };
    this.scheduleSave();
  }

  private recordMode(stableId: string, mode: GuidedMode): void {
    this.pluginData = {
      ...this.pluginData,
      lastModeByTemplateId: { ...this.pluginData.lastModeByTemplateId, [stableId]: mode },
    };
    this.scheduleSave();
  }

  private updatePreferences(patch: Partial<FormulaPilotPreferences>): void {
    this.pluginData = { ...this.pluginData, preferences: { ...this.pluginData.preferences, ...patch } };
    this.surface?.setPreferences({
      showPreview: this.pluginData.preferences.showPreview,
      numberShortcuts: this.pluginData.preferences.enableNumberShortcuts,
    });
    this.scheduleSave();
  }

  private async clearUsageHistory(): Promise<void> {
    try {
      await this.enqueue(async () => {
        if (!this.canPersist) throw new Error("数据格式不兼容");
        const previous = this.pluginData;
        const cleared = { ...previous, usage: {}, lastModeByTemplateId: {} };
        await this.saveData(STORAGE_NAME, cleared);
        this.baseline = cleared;
        this.pluginData = mergePending(previous, this.pluginData, cleared);
      });
    } catch (error) {
      showMessage(`使用历史未能清除：${String(error)}`, 5000, "error");
      return;
    }
    showMessage(this.text("historyCleared", "使用历史已清除"));
    this.closeSurface();
  }

  private scheduleSave(): void {
    if (!this.canPersist) return;
    if (this.saveTimer !== undefined) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = undefined;
      void this.saveCurrentData();
    }, 400);
  }

  private flushSave(): Promise<void> {
    if (!this.canPersist || this.saveTimer === undefined) return this.storageQueue;
    window.clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    return this.saveCurrentData();
  }

  private async saveCurrentData(): Promise<void> {
    try {
      await this.enqueue(async () => {
        if (!this.canPersist) return;
        const snapshot = this.pluginData;
        await this.saveData(STORAGE_NAME, snapshot);
        this.baseline = snapshot;
      });
    } catch (error) {
      showMessage(`公式领航员设置保存失败：${String(error)}`, 5000, "error");
    }
  }

  private text(key: (typeof COMMANDS)[number] | string, fallback: string): string {
    const value = this.i18n[key];
    return typeof value === "string" ? value : fallback;
  }
}
