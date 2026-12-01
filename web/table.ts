/* Tables. A table is drawn as a grid in place of its markdown, and turns back into its markdown while the
   cursor is in it, to be edited. A press on a cell puts the cursor at the end of that cell's words. */

import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { follow } from "./host.ts";

/** A piece of a cell: plain words, or words inside bold, italic, code, strikethrough or a link. */
export type Piece = string | { tag: "code" | "em" | "strong" | "s" | "a"; href?: string; kids: Piece[] };
/** A cell, and where its words end, counted from the start of the table. */
export type Cell = { end: number; pieces: Piece[] };
export type Table = { align: string[]; head: Cell[]; rows: Cell[][] };

const tags: Record<string, "code" | "em" | "strong" | "s" | "a"> = {
  InlineCode: "code",
  Emphasis: "em",
  StrongEmphasis: "strong",
  Strikethrough: "s",
  Link: "a",
  Autolink: "a",
};
/** The characters that make the markdown: left out of what is drawn. */
const syntax = new Set(["EmphasisMark", "CodeMark", "LinkMark", "StrikethroughMark", "LinkTitle", "LinkLabel"]);

function pieces(state: EditorState, node: SyntaxNode, from: number, to: number): Piece[] {
  const out: Piece[] = [];
  const words = (a: number, b: number) => {
    if (b > a) out.push(state.sliceDoc(a, b));
  };
  let at = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    words(at, child.from);
    at = child.to;
    const tag = tags[child.name];
    if (tag) {
      const address = child.getChild("URL");
      const kids = pieces(state, child, child.from, child.to);
      out.push({ tag, href: address ? state.sliceDoc(address.from, address.to) : undefined, kids });
    } else if (child.name === "URL") {
      // Inside a link, an address is not drawn; written out on its own, it is the link.
      const href = state.sliceDoc(child.from, child.to);
      if (node.name === "Autolink") out.push(href);
      else if (node.name !== "Link") out.push({ tag: "a", href, kids: [href] });
    } else if (child.name === "Escape") {
      words(child.from + 1, child.to);
    } else if (!syntax.has(child.name)) {
      out.push(...pieces(state, child, child.from, child.to));
    }
  }
  words(at, to);
  return out;
}

/** A row's cells, with an empty one wherever two bars stand together. */
function cells(state: EditorState, row: SyntaxNode, start: number): Cell[] {
  const out: Cell[] = [];
  let waiting = false;
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableCell") {
      out.push({ end: child.to - start, pieces: pieces(state, child, child.from, child.to) });
      waiting = false;
    } else if (child.name === "TableDelimiter") {
      if (waiting) out.push({ end: child.from - start, pieces: [] });
      waiting = true;
    }
  }
  return out;
}

export function readTable(state: EditorState, node: SyntaxNode): Table | null {
  const header = node.getChild("TableHeader");
  const rule = node.getChild("TableDelimiter");
  if (!header || !rule) return null;
  const align = state
    .sliceDoc(rule.from, rule.to)
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (part.startsWith(":") && part.endsWith(":") ? "center" : part.endsWith(":") ? "right" : part.startsWith(":") ? "left" : ""));
  return {
    align,
    head: cells(state, header, node.from),
    rows: node.getChildren("TableRow").map((row) => cells(state, row, node.from)),
  };
}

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

class TableView extends WidgetType {
  constructor(
    readonly table: Table,
    readonly source: string,
  ) {
    super();
  }
  eq(other: TableView) {
    return other.source === this.source;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "doc-table-view";
    const table = document.createElement("table");
    const columns = Math.max(this.table.head.length, ...this.table.rows.map((row) => row.length));
    const row = (list: Cell[], tag: "th" | "td") => {
      const tr = document.createElement("tr");
      for (let i = 0; i < columns; i++) {
        const cell = document.createElement(tag);
        const align = this.table.align[i];
        if (align) cell.style.textAlign = align;
        const from = list[i];
        if (from) {
          cell.dataset.end = String(from.end);
          const only = from.pieces.length === 1 ? from.pieces[0] : undefined;
          if (typeof only === "object" && only.tag === "code") cell.className = "doc-cell-code";
          draw(cell, from.pieces);
        }
        tr.append(cell);
      }
      return tr;
    };
    const head = document.createElement("thead");
    head.append(row(this.table.head, "th"));
    const body = document.createElement("tbody");
    for (const list of this.table.rows) body.append(row(list, "td"));
    table.append(head, body);
    wrap.append(table);

    wrap.addEventListener("mousedown", (event) => {
      const target = event.target as Element;
      event.preventDefault();
      const href = event.metaKey || event.ctrlKey ? target.closest<HTMLElement>("[data-href]")?.dataset.href : undefined;
      if (href) {
        follow(href);
        return;
      }
      const end = Number(target.closest<HTMLElement>("[data-end]")?.dataset.end ?? 0);
      view.dispatch({ selection: { anchor: view.posAtDOM(wrap) + end } });
      view.focus();
    });
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

/** Tells the tables whether the editor is being typed in: while it is not, none shows its markdown. */
const setFocused = StateEffect.define<boolean>();

function drawn(state: EditorState, focused: boolean): DecorationSet {
  const out: Range<Decoration>[] = [];
  const selection = state.selection.ranges;
  syntaxTree(state).iterate({
    enter: (ref) => {
      if (ref.name === "Document") return true;
      // Only a table that stands on its own lines is drawn; one inside a list or a quote stays as markdown.
      if (ref.name !== "Table") return false;
      if (focused && selection.some((r) => r.from <= ref.to && r.to >= ref.from)) return false;
      if (state.doc.lineAt(ref.from).from !== ref.from || state.doc.lineAt(ref.to).to !== ref.to) return false;
      const table = readTable(state, ref.node);
      if (table) out.push(Decoration.replace({ widget: new TableView(table, state.sliceDoc(ref.from, ref.to)), block: true }).range(ref.from, ref.to));
      return false;
    },
  });
  return Decoration.set(out);
}

const tables = StateField.define<{ focused: boolean; set: DecorationSet }>({
  create: (state) => ({ focused: false, set: drawn(state, false) }),
  update(value, tr) {
    let focused = value.focused;
    for (const effect of tr.effects) if (effect.is(setFocused)) focused = effect.value;
    if (focused === value.focused && !tr.docChanged && !tr.selection && syntaxTree(tr.startState) === syntaxTree(tr.state)) return value;
    return { focused, set: drawn(tr.state, focused) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.set),
});

/** Whether the table that starts at `from` is drawn as a grid just now (and so has no lines of its own). */
export function isDrawn(state: EditorState, from: number): boolean {
  const value = state.field(tables, false);
  if (!value) return false;
  let found = false;
  value.set.between(from, from, (start) => {
    if (start === from) found = true;
  });
  return found;
}

export const tablePreview: Extension = [tables, EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing))];
