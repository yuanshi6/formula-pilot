import type { CandidateDefinition, GeneratedFormula, GuidedMode, UsageSnapshot } from "../../src/core/types";
import { generateBasicFormula } from "../../src/core/templates";
import { mathCompletionCandidates, findMathCommandQuery } from "./query";
import type { MathCommandQuery } from "./query";
import type { FormulaPilotSurface } from "./surface";

interface PlaceholderRange {
  from: number;
  to: number;
}

interface PlaceholderFrame {
  ranges: PlaceholderRange[];
  currentIndex: number;
  end: number;
}

export interface MathCompletionTarget {
  readonly textarea: HTMLTextAreaElement;
  readonly query: MathCommandQuery;
}

export interface MathCompletionCallbacks {
  getUsage(): UsageSnapshot;
  getPreferences(): { readonly enableNumberShortcuts: boolean };
  onCandidateSelected(target: MathCompletionTarget, candidate: CandidateDefinition): void;
  onCandidateInserted?(candidate: CandidateDefinition): void;
}

interface ActiveList {
  readonly target: MathCompletionTarget;
  readonly candidates: readonly CandidateDefinition[];
  selectedIndex: number;
  readonly fingerprint: string;
}

const isTextArea = (target: EventTarget | null): target is HTMLTextAreaElement =>
  target instanceof HTMLTextAreaElement;

export function makeInputEvent(target: Window & typeof globalThis, text: string): InputEvent {
  try {
    return new target.InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: text,
    });
  } catch {
    return new target.Event("input", { bubbles: true }) as InputEvent;
  }
}

export class NativeMathCompletion {
  private activeList?: ActiveList;
  private activeTextarea?: HTMLTextAreaElement;
  private composing = new WeakSet<HTMLTextAreaElement>();
  private suppressedQuery?: string;
  private readonly previousValues = new WeakMap<HTMLTextAreaElement, string>();
  private readonly placeholderFrames = new WeakMap<HTMLTextAreaElement, PlaceholderFrame[]>();
  private attached = false;

  constructor(
    private readonly surface: FormulaPilotSurface,
    private readonly callbacks: MathCompletionCallbacks,
  ) {}

  start(doc: Document = document): void {
    if (this.attached) return;
    this.attached = true;
    doc.addEventListener("input", this.onInput, true);
    doc.addEventListener("keydown", this.onKeydown, true);
    doc.addEventListener("compositionstart", this.onCompositionStart, true);
    doc.addEventListener("compositionend", this.onCompositionEnd, true);
    doc.addEventListener("focusout", this.onFocusOut, true);
    doc.addEventListener("focusin", this.onFocusIn, true);
    doc.addEventListener("selectionchange", this.onSelectionChange);
  }

  destroy(doc: Document = document): void {
    if (!this.attached) return;
    this.attached = false;
    doc.removeEventListener("input", this.onInput, true);
    doc.removeEventListener("keydown", this.onKeydown, true);
    doc.removeEventListener("compositionstart", this.onCompositionStart, true);
    doc.removeEventListener("compositionend", this.onCompositionEnd, true);
    doc.removeEventListener("focusout", this.onFocusOut, true);
    doc.removeEventListener("focusin", this.onFocusIn, true);
    doc.removeEventListener("selectionchange", this.onSelectionChange);
    this.hide();
    this.activeTextarea = undefined;
  }

  hide(): void {
    this.activeList = undefined;
    this.surface.hide();
  }

  getActiveTarget(): MathCompletionTarget | undefined {
    return this.activeList?.target;
  }

  setPlaceholderSession(textarea: HTMLTextAreaElement, formula: GeneratedFormula, baseOffset = 0): void {
    if (!this.attached || !textarea.isConnected || !this.isMathEditor(textarea) ||
        !formula.placeholders.length || textarea.value.slice(baseOffset, baseOffset + formula.latex.length) !== formula.latex) return;
    const frame: PlaceholderFrame = {
      currentIndex: 0,
      end: baseOffset + formula.cursorEnd,
      ranges: formula.placeholders.map(({ from, to }) => ({ from: baseOffset + from, to: baseOffset + to })),
    };
    this.previousValues.set(textarea, textarea.value);
    this.placeholderFrames.set(textarea, [frame]);
    this.selectCurrentPlaceholder(textarea, frame);
  }

  insertGenerated(target: MathCompletionTarget, formula: GeneratedFormula): void {
    this.replace(target, formula.latex, formula.placeholders);
  }

  insertCandidate(target: MathCompletionTarget, candidate: CandidateDefinition): void {
    if (candidate.type === "function") return;
    const formula = generateBasicFormula(candidate);
    this.replace(target, formula.latex, formula.placeholders);
    this.callbacks.onCandidateInserted?.(candidate);
  }

  replace(target: MathCompletionTarget, text: string, placeholders: GeneratedFormula["placeholders"] = []): void {
    const { textarea, query } = target;
    const windowRef = textarea.ownerDocument.defaultView;
    if (!windowRef || !textarea.isConnected || !this.isMathEditor(textarea)) return;
    if (textarea.value.slice(query.from, query.to) !== "\\" + query.text) return;
    const frame = this.placeholderFrames.get(textarea)?.[0];
    const active = frame?.ranges[frame.currentIndex];
    const nested = frame && active && query.from >= active.from && query.to <= active.to;
    if (nested) this.remapPlaceholderFrames([frame], query.from, query.to, text.length);
    else this.placeholderFrames.delete(textarea);
    textarea.setRangeText(text, query.from, query.to, "end");
    // Track the replacement once, before the host's synchronous input handlers.
    this.previousValues.set(textarea, textarea.value);
    textarea.dispatchEvent(makeInputEvent(windowRef, text));
    const pos = textarea.selectionStart;
    const inserted = findMathCommandQuery(textarea.value, pos);
    this.suppressedQuery = inserted ? `${inserted.from}:${pos}:${inserted.text}` : undefined;
    this.hide();
    if (placeholders.length) {
      const next = nested ? frame : { ranges: [] as PlaceholderRange[], currentIndex: 0, end: query.from + text.length };
      next.ranges.splice(next.currentIndex, 1, ...placeholders.map(({ from, to }) =>
        ({ from: query.from + from, to: query.from + to })));
      this.placeholderFrames.set(textarea, [next]);
      this.selectCurrentPlaceholder(textarea, next);
    }
    textarea.focus({ preventScroll: true });
  }

  private onInput = (event: Event): void => {
    if (!isTextArea(event.target) || !this.isMathEditor(event.target)) return;
    const textarea = event.target;
    this.suppressedQuery = undefined;
    this.trackUserInput(textarea);
    if (this.composing.has(textarea) || (event instanceof InputEvent && event.isComposing)) {
      this.hide();
      return;
    }
    queueMicrotask(() => this.refresh(textarea));
  };

  private onKeydown = (event: KeyboardEvent): void => {
    if (!isTextArea(event.target) || !this.isMathEditor(event.target)) return;
    const textarea = event.target;
    if (event.isComposing || event.keyCode === 229 || this.composing.has(textarea)) return;
    const list = this.activeList;
    if (list && list.target.textarea === textarea && this.surface.isVisible()) {
      if (event.repeat && (event.key === "Enter" || event.key === "Tab" || /^[1-7]$/.test(event.key))) {
        this.consume(event);
        return;
      }
      if (this.callbacks.getPreferences().enableNumberShortcuts && /^[1-7]$/.test(event.key)) {
        const targetIndex = Math.floor(list.selectedIndex / 7) * 7 + Number(event.key) - 1;
        if (targetIndex < list.candidates.length) {
          this.consume(event);
          this.selectSurfaceCandidate(targetIndex);
        }
        return;
      }
      switch (event.key) {
        case "ArrowDown":
          this.consume(event);
          this.moveSelection(1);
          return;
        case "ArrowUp":
          this.consume(event);
          this.moveSelection(-1);
          return;
        case "PageDown":
          this.consume(event);
          this.changePage(1);
          return;
        case "PageUp":
          this.consume(event);
          this.changePage(-1);
          return;
        case "Enter":
        case "Tab":
          this.consume(event);
          this.selectSurfaceCandidate(list.selectedIndex);
          return;
        case "Escape":
          this.consume(event);
          this.suppressedQuery = list.fingerprint;
          this.hide();
          return;
        case "ArrowLeft":
        case "ArrowRight":
          this.hide();
          return;
      }
    }

    if (event.key === "Escape" && this.placeholderFrames.delete(textarea)) {
      this.consume(event);
      return;
    }
    if (event.key === "Tab" && this.advancePlaceholder(textarea, event.shiftKey)) {
      this.consume(event);
    }
  };

  private onCompositionStart = (event: CompositionEvent): void => {
    if (!isTextArea(event.target) || !this.isMathEditor(event.target)) return;
    this.composing.add(event.target);
    this.hide();
  };

  private onCompositionEnd = (event: CompositionEvent): void => {
    if (!isTextArea(event.target) || !this.isMathEditor(event.target)) return;
    const textarea = event.target;
    this.composing.delete(textarea);
    const windowRef = textarea.ownerDocument.defaultView;
    windowRef?.requestAnimationFrame(() => this.refresh(textarea));
  };

  private onFocusOut = (event: FocusEvent): void => {
    if (!isTextArea(event.target)) return;
    this.composing.delete(event.target);
    if (this.activeList?.target.textarea === event.target && !this.surface.contains(event.relatedTarget)) this.hide();
  };

  private onFocusIn = (event: FocusEvent): void => {
    if (isTextArea(event.target) && this.isMathEditor(event.target)) {
      if (this.activeTextarea !== event.target) this.suppressedQuery = undefined;
      this.activeTextarea = event.target;
      this.previousValues.set(event.target, event.target.value);
      return;
    }
    if (!this.surface.contains(event.target) && event.target !== this.activeTextarea) this.hide();
  };

  private onSelectionChange = (): void => {
    const textarea = this.activeTextarea;
    if (!textarea || textarea.ownerDocument.activeElement !== textarea || this.composing.has(textarea)) return;
    queueMicrotask(() => this.refresh(textarea));
  };

  private isMathEditor(textarea: HTMLTextAreaElement): boolean {
    const util = textarea.closest<HTMLElement>(".protyle-util");
    if (!util || util.classList.contains("fn__none")) return false;
    const title = util.querySelector<HTMLElement>(".block__icons .resize__move")?.textContent?.trim();
    if (!title) return false;
    const language = (window as Window & {
      siyuan?: { languages?: Record<string, string> };
    }).siyuan?.languages;
    return title === language?.math || title === language?.["inline-math"] || title === "公式" || title === "行内公式";
  }

  private refresh(textarea: HTMLTextAreaElement): void {
    if (!this.attached || !this.isMathEditor(textarea) || !textarea.isConnected || textarea.ownerDocument.activeElement !== textarea || this.composing.has(textarea)) return;
    this.activeTextarea = textarea;
    const query = findMathCommandQuery(textarea.value, textarea.selectionStart);
    if (!query || textarea.selectionStart !== textarea.selectionEnd) {
      this.suppressedQuery = undefined;
      this.hide();
      return;
    }
    const fingerprint = `${query.from}:${query.to}:${query.text}`;
    if (this.suppressedQuery === fingerprint) return;
    if (this.suppressedQuery && this.suppressedQuery !== fingerprint) this.suppressedQuery = undefined;
    const candidates = mathCompletionCandidates(query.text, this.callbacks.getUsage());
    const previousIndex = this.activeList?.target.textarea === textarea ? this.activeList.selectedIndex : 0;
    this.activeList = {
      target: { textarea, query },
      candidates,
      selectedIndex: Math.min(previousIndex, Math.max(0, candidates.length - 1)),
      fingerprint,
    };
    this.renderList();
  }

  private renderList(): void {
    const list = this.activeList;
    if (!list) return;
    const anchor = this.measureCaret(list.target.textarea);
    this.surface.renderCandidates({
      candidates: list.candidates,
      selectedIndex: list.selectedIndex,
      query: list.target.query.text,
      searchable: false,
      anchor,
    });
  }

  selectSurfaceCandidate(index: number): void {
    const list = this.activeList;
    const candidate = list?.candidates[index];
    if (!list || !candidate) return;
    this.callbacks.onCandidateSelected(list.target, candidate);
  }

  moveSelection(direction: -1 | 1): void {
    const list = this.activeList;
    if (!list || list.candidates.length === 0) return;
    list.selectedIndex = (list.selectedIndex + direction + list.candidates.length) % list.candidates.length;
    this.renderList();
  }

  changePage(direction: -1 | 1): void {
    const list = this.activeList;
    if (!list || list.candidates.length === 0) return;
    const pageCount = Math.max(1, Math.ceil(list.candidates.length / 7));
    const page = Math.floor(list.selectedIndex / 7);
    const nextPage = Math.max(0, Math.min(pageCount - 1, page + direction));
    list.selectedIndex = Math.min(nextPage * 7, list.candidates.length - 1);
    this.renderList();
  }

  private advancePlaceholder(textarea: HTMLTextAreaElement, backwards: boolean): boolean {
    const frame = this.placeholderFrames.get(textarea)?.[0];
    if (!frame) return false;
    const current = frame.ranges[frame.currentIndex];
    if (!current || textarea.selectionStart < current.from || textarea.selectionEnd > current.to) {
      this.placeholderFrames.delete(textarea);
      return false;
    }
    frame.currentIndex = Math.max(0, frame.currentIndex + (backwards ? -1 : 1));
    if (frame.currentIndex < frame.ranges.length) this.selectCurrentPlaceholder(textarea, frame);
    else {
      this.placeholderFrames.delete(textarea);
      textarea.setSelectionRange(frame.end, frame.end);
    }
    return true;
  }

  private selectCurrentPlaceholder(textarea: HTMLTextAreaElement, frame: PlaceholderFrame): void {
    const range = frame.ranges[frame.currentIndex];
    if (!range) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(range.from, range.to);
  }

  private trackUserInput(textarea: HTMLTextAreaElement): void {
    const oldValue = this.previousValues.get(textarea);
    const newValue = textarea.value;
    this.previousValues.set(textarea, newValue);
    if (oldValue === undefined || oldValue === newValue) return;
    let from = 0;
    while (from < oldValue.length && from < newValue.length && oldValue[from] === newValue[from]) from += 1;
    let oldEnd = oldValue.length;
    let newEnd = newValue.length;
    while (oldEnd > from && newEnd > from && oldValue[oldEnd - 1] === newValue[newEnd - 1]) {
      oldEnd -= 1;
      newEnd -= 1;
    }
    this.remapPlaceholderFrames(this.placeholderFrames.get(textarea) ?? [], from, oldEnd, newEnd - from);
  }

  private remapPlaceholderFrames(frames: PlaceholderFrame[], from: number, to: number, replacementLength: number): void {
    const delta = replacementLength - (to - from);
    for (const frame of frames) {
      if (from <= frame.end) frame.end += delta;
      frame.ranges = frame.ranges.map((range, index) => {
        if (range.from <= from && range.to >= to && index === frame.currentIndex) {
          return { from: range.from, to: range.to + delta };
        }
        if (range.from >= to) return { from: range.from + delta, to: range.to + delta };
        if (range.to <= from) return range;
        return { from: range.from, to: Math.max(range.from, range.to + delta) };
      });
    }
  }

  private measureCaret(textarea: HTMLTextAreaElement): DOMRect {
    const fallback = textarea.getBoundingClientRect();
    const doc = textarea.ownerDocument;
    const windowRef = doc.defaultView;
    if (!windowRef) return fallback;
    const style = windowRef.getComputedStyle(textarea);
    const mirror = doc.createElement("div");
    const before = doc.createTextNode(textarea.value.slice(0, textarea.selectionStart));
    const marker = doc.createElement("span");
    marker.textContent = textarea.value.slice(textarea.selectionStart, textarea.selectionStart + 1) || "\u200b";
    mirror.style.position = "fixed";
    mirror.style.left = `${fallback.left}px`;
    mirror.style.top = `${fallback.top}px`;
    mirror.style.visibility = "hidden";
    mirror.style.pointerEvents = "none";
    mirror.style.whiteSpace = "pre-wrap";
    mirror.style.overflowWrap = "break-word";
    mirror.style.wordBreak = "normal";
    mirror.style.boxSizing = style.boxSizing;
    mirror.style.width = `${textarea.clientWidth}px`;
    mirror.style.font = style.font;
    mirror.style.letterSpacing = style.letterSpacing;
    mirror.style.lineHeight = style.lineHeight;
    mirror.style.padding = style.padding;
    mirror.style.border = style.border;
    mirror.style.textAlign = style.textAlign;
    mirror.style.tabSize = style.tabSize;
    mirror.append(before, marker);
    doc.body.append(mirror);
    const markerRect = marker.getBoundingClientRect();
    const left = markerRect.left - textarea.scrollLeft;
    const top = markerRect.top - textarea.scrollTop;
    mirror.remove();
    if (markerRect.width === 0 && markerRect.height === 0) {
      return new windowRef.DOMRect(fallback.left, fallback.bottom, Math.max(1, fallback.width), 0);
    }
    return new windowRef.DOMRect(left, top, markerRect.width, markerRect.height);
  }

  private consume(event: KeyboardEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }
}
