/* The rendered table is the editor. The browser handles the caret, selection and text input inside each
   cell. Changes go straight into the same Markdown document and undo history as the surrounding prose. */

import { isolateHistory, redo, undo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { StateEffect } from "@codemirror/state";
import { type EditorView, WidgetType } from "@codemirror/view";
import { follow } from "./host.ts";
import type { Cell, Piece, Table } from "./table.ts";
import { type Action, changeTable, columns, type Target } from "./table-edit.ts";
import { editWords, formatWords, sourceOffset } from "./table-inline.ts";

export const selectCell = StateEffect.define<ActiveCell | null | "source">();
export const moveCell = StateEffect.define<{ before: Target; after: Target }>();
export type ActiveCell = Target & { match?: { from: number; to: number; pending: boolean } };

function draw(parent: HTMLElement, list: Piece[]) {
  for (const piece of list) {
    if (typeof piece === "string") {
      parent.append(piece);
      continue;
    }
    const el = document.createElement(piece.tag === "a" ? "span" : piece.tag);
    if (piece.tag === "a") {
      el.className = "doc-link";
      if (piece.href) el.dataset.href = piece.href;
    } else if (piece.tag === "code") {
      el.className = "doc-code-inline";
    }
    draw(el, piece.kids);
    parent.append(el);
  }
}

/** Count the visible characters before a caret, including those in nested links or emphasis. */
function selection(cell: HTMLElement) {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !cell.contains(sel.anchorNode) || !cell.contains(sel.focusNode)) return;
  const range = sel.getRangeAt(0);
  const before = document.createRange();
  before.selectNodeContents(cell);
  before.setEnd(range.startContainer, range.startOffset);
  const from = before.toString().length;
  return { from, to: from + range.toString().length };
}

function select(cell: HTMLElement, from: number, to = from) {
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(false);
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  let start = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const end = start + node.textContent!.length;
    if (from >= start && from <= end) range.setStart(node, from - start);
    if (to <= end) {
      range.setEnd(node, to - start);
      break;
    }
    start = end;
  }
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Keep the browser's live text nodes while typing, especially during composition. */
function paint(field: HTMLTableCellElement, cell?: Cell) {
  const parts = cell?.pieces ?? [];
  const only = parts.length === 1 ? parts[0] : undefined;
  field.classList.toggle("doc-cell-code", typeof only === "object" && only.tag === "code");
  const fresh = document.createElement("div");
  draw(fresh, parts);
  if (field.childNodes.length === fresh.childNodes.length &&
      Array.from(field.childNodes).every((node, i) => node.isEqualNode(fresh.childNodes[i]!))) return;
  const saved = document.activeElement === field && selection(field);
  field.replaceChildren(...fresh.childNodes);
  if (saved) select(field, saved.from, saved.to);
}

function div(name: string) {
  const el = document.createElement("div");
  el.className = "doc-table-" + name;
  return el;
}

export function rawSwitch(checked: boolean, toggle: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "doc-table-switch";
  button.setAttribute("role", "switch");
  button.setAttribute("aria-label", "Raw Markdown");
  button.setAttribute("aria-checked", String(checked));
  button.title = checked ? "Show rendered table" : "Show raw Markdown for this table";
  button.textContent = "Raw";
  button.onmousedown = (event) => event.preventDefault();
  button.onclick = toggle;
  return button;
}

function bar(axis: "row" | "column", buttons: [Action, string, string][]) {
  const group = div("bar");
  group.classList.add("doc-table-" + axis);
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Selected " + axis);
  for (const [action, label, title] of buttons) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.action = action;
    button.title = title;
    button.setAttribute("aria-label", title);
    const sign = document.createElement("span");
    sign.textContent = action === axis ? "−" : "+";
    button.append(sign, label);
    group.append(button);
  }
  return group;
}

class RenderedTable {
  readonly root = div("view");
  private readonly scroll = div("scroll");
  private readonly grid = document.createElement("table");
  private readonly top = div("top");
  private readonly toggle = rawSwitch(false, () => this.showSource());
  private readonly horizontal = bar("column", [
    ["left", "Left", "Insert column to the left"],
    ["column", "Column", "Remove column"],
    ["right", "Right", "Insert column to the right"],
  ]);
  private readonly vertical = bar("row", [
    ["above", "Above", "Insert row above"],
    ["row", "Row", "Remove row"],
    ["below", "Below", "Insert row below"],
  ]);
  private readonly observer = new ResizeObserver(() => {
    if (this.at && !this.at.match?.pending) this.place();
  });
  private table!: Table;
  private at: ActiveCell | null = null;
  private composing = false;
  private replacing?: { cell: Cell; from: number; to: number; end: number };

  // Select All in the Mac Edit menu can select the outer editor even when a cell has focus.
  private readonly containSelection = () => {
    const sel = window.getSelection();
    if (!this.at || !sel || sel.isCollapsed) return;
    const field = this.field(this.at);
    if (document.activeElement === field && !field.contains(sel.anchorNode) && sel.containsNode(field, true)) {
      select(field, 0, field.textContent!.length);
    }
  };

  constructor(private readonly view: EditorView) {
    this.top.append(this.toggle, this.horizontal);
    this.scroll.append(this.grid);
    this.root.append(this.top, this.scroll, this.vertical);
    this.scroll.onscroll = () => { if (this.at && !this.at.match?.pending) this.place(); };

    this.root.onmousedown = (event) => {
      const target = event.target as Element;
      const href = (event.metaKey || event.ctrlKey) && target.closest<HTMLElement>("[data-href]")?.dataset.href;
      if (href) {
        event.preventDefault();
        follow(href);
      } else if (target.closest("button")) event.preventDefault();
    };
    this.root.onclick = (event) => {
      const action = (event.target as Element).closest("button")?.dataset.action as Action | undefined;
      if (action) this.change(action);
    };
    this.root.addEventListener("focusin", ({ target }) => {
      if (!(target instanceof HTMLTableCellElement)) return;
      document.addEventListener("selectionchange", this.containSelection);
      const row = (target.parentElement as HTMLTableRowElement).rowIndex, col = target.cellIndex;
      if (this.at?.row === row && this.at.col === col && !this.at.match) return;
      const from = view.posAtDOM(this.root);
      view.dispatch({
        selection: { anchor: from },
        effects: selectCell.of({ from, row, col }),
        annotations: isolateHistory.of("after"),
        scrollIntoView: true,
      });
    });
    this.root.addEventListener("focusout", (event) => {
      document.removeEventListener("selectionchange", this.containSelection);
      this.replacing = undefined;
      if (this.root.contains(event.relatedTarget as Node | null)) return;
      // Give a click in another table or in the surrounding text time to set its own selection.
      setTimeout(() => {
        if (this.at && !this.at.match?.pending && this.root.isConnected && !this.root.contains(document.activeElement)) {
          view.dispatch({ effects: selectCell.of(null) });
        }
      });
    });
    this.root.onkeydown = (event) => this.key(event);
    this.root.addEventListener("beforeinput", (event) => {
      // Keep the original selection for the whole run of typing that replaces it. Otherwise only
      // the first letter would inherit a link or emphasis in the middle of a sentence.
      if (event.inputType === "insertText" && this.at) {
        const range = selection(this.field(this.at));
        if (range && range.from === range.to && range.from === this.replacing?.end) return;
        const cell = this.cell();
        this.replacing = cell && range && range.from !== range.to ? { cell, ...range, end: range.to } : undefined;
      } else this.replacing = undefined;
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        event.preventDefault();
        (event.inputType === "historyUndo" ? undo : redo)(view);
      } else if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") {
        event.preventDefault();
        this.advance(false, false);
      }
    });
    this.root.addEventListener("compositionstart", () => { this.composing = true; });
    this.root.addEventListener("compositionend", () => {
      this.composing = false;
      if (this.at) this.input(this.field(this.at));
    });
    this.root.oninput = (event) => {
      if (event.target instanceof HTMLTableCellElement) this.input(event.target);
    };
    this.root.onpaste = (event) => {
      if (!this.at || !(event.target instanceof HTMLTableCellElement) || !event.clipboardData) return;
      event.preventDefault();
      const field = event.target;
      const range = selection(field);
      const text = event.clipboardData.getData("text/plain").replace(/[\r\n]+/g, " ");
      if (!range || !text) return;
      const value = field.textContent!;
      this.change({ text: editWords(this.cell(), value.slice(0, range.from) + text + value.slice(range.to), range.from + text.length, range) });
      select(field, range.from + text.length);
    };
  }

  private field({ row, col }: Target) {
    return this.grid.rows[row]!.cells[col]!;
  }

  private cell() {
    const { row, col } = this.at!;
    return (row ? this.table.rows[row - 1]! : this.table.head)[col];
  }

  private showSource() {
    if (!this.at) return;
    const { from, row } = this.at;
    const doc = this.view.state.doc;
    const line = doc.line(doc.lineAt(from).number + (row ? row + 1 : 0));
    const cell = this.cell();
    let anchor = line.to, head = line.to;
    if (cell) {
      const range = selection(this.field(this.at)) ?? { from: 0, to: 0 };
      const start = line.from + cell.offset;
      anchor = start + sourceOffset(cell, range.from);
      head = range.from === range.to ? anchor : start + sourceOffset(cell, range.to, true);
    }
    this.view.dispatch({
      selection: { anchor, head },
      effects: selectCell.of("source"),
      annotations: isolateHistory.of("full"),
      scrollIntoView: true,
    });
    this.view.focus();
  }

  private input(field: HTMLTableCellElement) {
    if (!this.at || this.composing || this.field(this.at) !== field) return;
    const value = field.textContent!.replaceAll("\u00a0", " ");
    const caret = selection(field)?.from ?? value.length;
    const run = this.replacing;
    if (run && run.cell.value.slice(0, run.from) === value.slice(0, run.from) && run.cell.value.slice(run.to) === value.slice(caret)) {
      run.end = caret;
      this.change({ text: editWords(run.cell, value, caret, run) });
    } else {
      this.replacing = undefined;
      this.change({ text: editWords(this.cell(), value, caret) });
    }
  }

  private updateRows(table: Table, width: number, rebuild: boolean) {
    const previous = this.table;
    if (rebuild) {
      this.grid.replaceChildren();
      this.grid.createTHead();
      this.grid.createTBody();
    }
    const rows = [table.head, ...table.rows];
    rows.forEach((cells, r) => {
      const line = rebuild ? (r ? this.grid.tBodies[0]! : this.grid.tHead!).insertRow() : this.grid.rows[r]!;
      const before = r ? previous?.rows[r - 1] : previous?.head;
      for (let c = 0; c < width; c++) {
        if (rebuild) {
          const field = document.createElement(r ? "td" : "th");
          field.contentEditable = "plaintext-only";
          line.append(field);
        }
        const field = line.cells[c]!;
        if (rebuild || before?.[c]?.text !== cells[c]?.text) paint(field, cells[c]);
        if (rebuild || previous.head[c]?.value !== table.head[c]?.value) {
          const name = table.head[c]?.value || "column " + (c + 1);
          field.setAttribute("aria-label", (r ? "Row " + r : "Header") + ", " + name);
        }
        if (rebuild || previous.align[c] !== table.align[c]) field.style.textAlign = table.align[c] ?? "";
      }
    });
  }

  update(table: Table, at: ActiveCell | null) {
    const width = columns(table);
    const old = this.at;
    const rebuild = this.grid.rows.length !== table.rows.length + 1 || this.grid.rows[0]?.cells.length !== width;
    if (old) {
      const field = this.field(old);
      field.classList.remove("doc-cell-active");
      // Resolve transient leading/trailing spaces when leaving a cell.
      if (!rebuild && (old.row !== at?.row || old.col !== at.col)) {
        paint(field, (old.row ? table.rows[old.row - 1]! : table.head)[old.col]);
      }
    }
    this.at = at;
    if (this.table !== table) this.updateRows(table, width, rebuild);
    this.table = table;
    this.top.hidden = this.vertical.hidden = !at || !!at.match?.pending;
    if (!at) {
      this.observer.disconnect();
      return;
    }
    if (!old) {
      this.observer.observe(this.view.scrollDOM);
      this.observer.observe(this.scroll);
      this.observer.observe(this.grid);
    }
    const selected = this.field(at);
    selected.classList.add("doc-cell-active");
    if (at.match?.pending) return;
    this.vertical.children[0]!.toggleAttribute("hidden", !at.row);
    this.vertical.children[1]!.toggleAttribute("hidden", !at.row);
    this.horizontal.children[1]!.toggleAttribute("hidden", width === 1);
    queueMicrotask(() => {
      if (!selected.isConnected || this.at !== at) return;
      this.place();
      if (document.activeElement !== selected) {
        selected.focus({ preventScroll: true });
        if (!at.match) select(selected, !old && !at.row && !at.col ? 0 : selected.textContent!.length);
      }
      if (at.match) select(selected, at.match.from, at.match.to);
    });
  }

  private change(action: Action | { text: string }, at = this.at) {
    if (!at || !this.at) return;
    const edit = changeTable(this.view.state.doc, this.table, at, action);
    if (!edit) return;
    const typing = typeof action === "object";
    this.view.dispatch({
      changes: edit.changes,
      effects: moveCell.of({ before: this.at, after: edit.target }),
      scrollIntoView: true,
      userEvent: typing ? "input.type" : "input.table",
      annotations: typing ? undefined : isolateHistory.of("full"),
    });
  }

  private finish(backwards: boolean) {
    const { from } = this.at!;
    const doc = this.view.state.doc;
    const end = doc.line(doc.lineAt(from).number + this.grid.rows.length).to;
    const anchor = backwards ? Math.max(0, from - 1) : Math.min(doc.length, end + 1);
    this.view.dispatch({ effects: selectCell.of(null), selection: { anchor } });
    this.view.focus();
  }

  private advance(across: boolean, backwards: boolean, caret?: number) {
    if (!this.at) return;
    const { from, row, col } = this.at;
    const step = backwards ? -1 : 1;
    const width = this.grid.rows[0]!.cells.length;
    const next = row * width + col + (across ? step : step * width);
    const r = Math.floor(next / width);
    const c = next % width;
    if (r < 0) this.finish(true);
    else if (r === this.grid.rows.length) {
      if (caret === undefined) this.change("below", { from, row, col: c });
      else this.finish(false);
    } else {
      const field = this.field({ from, row: r, col: c });
      field.focus({ preventScroll: true });
      const length = field.textContent!.length;
      if (caret === undefined) select(field, 0, length);
      else select(field, across ? (backwards ? length : 0) : Math.min(caret, length));
    }
  }

  /** Let the native caret move within wrapped text. At a cell edge move focus along with it. */
  private arrow(key: string) {
    const field = this.field(this.at!);
    const range = selection(field);
    if (!range) return false;
    const across = key === "ArrowLeft" || key === "ArrowRight";
    const backwards = key === "ArrowLeft" || key === "ArrowUp";
    if (across) {
      if (range.from !== range.to || range.from !== (backwards ? 0 : field.textContent!.length)) return false;
    } else {
      const caret = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
      const contents = document.createRange();
      contents.selectNodeContents(field);
      const box = contents.getBoundingClientRect();
      const gap = backwards ? caret.top - box.top : box.bottom - caret.bottom;
      if (caret.height && gap > caret.height / 2) return false;
    }
    this.advance(across, backwards, range.from);
    return true;
  }

  private key(event: KeyboardEvent) {
    if (!this.at || event.isComposing || event.altKey) return;
    if (event.metaKey || event.ctrlKey) {
      this.replacing = undefined;
      const key = event.key.toLowerCase();
      if (key === "a") {
        const field = this.field(this.at);
        select(field, 0, field.textContent!.length);
      } else if (key === "z") (event.shiftKey ? redo : undo)(this.view);
      else if (key === "y") redo(this.view);
      else if (key === "f") openSearchPanel(this.view);
      else if (key === "b" || key === "i") {
        const range = selection(this.field(this.at)), cell = this.cell();
        if (cell && range && range.from !== range.to) {
          this.change({ text: formatWords(cell, range.from, range.to, key === "b" ? "strong" : "em") });
        }
      } else return;
    } else if (event.key === "Escape") this.finish(false);
    else if (event.key === "Tab" || event.key === "Enter") this.advance(event.key === "Tab", event.shiftKey);
    else if (!event.shiftKey && event.key.startsWith("Arrow")) {
      if (!this.arrow(event.key)) return;
    } else return;
    event.preventDefault();
  }

  destroy() {
    this.observer.disconnect();
    document.removeEventListener("selectionchange", this.containSelection);
  }

  private place() {
    const cell = this.field(this.at!).getBoundingClientRect();
    const box = this.root.getBoundingClientRect();
    const table = this.grid.getBoundingClientRect();
    const half = this.horizontal.offsetWidth / 2;
    const center = cell.left + cell.width / 2 - box.left;
    const left = this.toggle.offsetWidth + 6 + half;
    this.horizontal.style.left = Math.max(left, Math.min(box.width - half, center)) + "px";
    const edge = Math.min(this.scroll.getBoundingClientRect().right, table.right);
    this.vertical.classList.toggle("compact", edge + 92 > this.view.scrollDOM.clientWidth);
    this.vertical.style.left = edge - box.left + 6 + "px";
    this.vertical.style.top = cell.top + cell.height / 2 - box.top + "px";
    this.root.style.setProperty("--cell-x", cell.left - table.left + "px");
    this.root.style.setProperty("--cell-y", cell.top - table.top + "px");
    this.root.style.setProperty("--cell-width", cell.width + "px");
    this.root.style.setProperty("--cell-height", cell.height + "px");
  }
}

const views = new WeakMap<HTMLElement, RenderedTable>();

export class TableView extends WidgetType {
  constructor(readonly table: Table, readonly source: string, readonly active: ActiveCell | null) {
    super();
  }
  eq(other: TableView) {
    return this.source === other.source && this.active === other.active;
  }
  toDOM(view: EditorView) {
    const rendered = new RenderedTable(view);
    views.set(rendered.root, rendered);
    rendered.update(this.table, this.active);
    return rendered.root;
  }
  updateDOM(dom: HTMLElement) {
    views.get(dom)!.update(this.table, this.active);
    return true;
  }
  destroy(dom: HTMLElement) {
    views.get(dom)!.destroy();
  }
}
