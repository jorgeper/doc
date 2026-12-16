/* Tables. Reading and editing share the same rendered cells. The parser supplies their boundaries and
   the formatting around their words, including the parts a person doesn't see, like link destinations. */

import { invertedEffects, isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { searchPanelOpen } from "@codemirror/search";
import { type EditorState, type Extension, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, ViewPlugin } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { columns, type Target } from "./table-edit.ts";
import { visibleOffset } from "./table-inline.ts";
import { type ActiveCell, moveCell, rawSwitch, selectCell, TableView } from "./table-view.ts";

/** A piece of a cell: plain words, or words inside bold, italic, code, strikethrough or a link. */
export type Piece = string | { tag: "code" | "em" | "strong" | "s" | "a"; href?: string; kids: Piece[] };
/** The two hidden ends of a formatted span. Its positions count only the visible text. */
export type Mark = { from: number; to: number; open: string; close: string; tag: string };
export type Cell = { text: string; offset: number; pieces: Piece[]; value: string; marks: Mark[] };
export type Table = { rules: string[]; align: string[]; head: Cell[]; rows: Cell[][] };

const tags: Record<string, "code" | "em" | "strong" | "s" | "a"> = {
  InlineCode: "code",
  Emphasis: "em",
  StrongEmphasis: "strong",
  Strikethrough: "s",
  Link: "a",
  Autolink: "a",
};

function pieces(state: EditorState, node: SyntaxNode, from: number, to: number, cell: Cell): Piece[] {
  const out: Piece[] = [];
  const words = (a: number, b: number) => {
    if (b <= a) return;
    const text = state.sliceDoc(a, b);
    let shown = text;
    if (node.name === "InlineCode") {
      // Inside code Lezer leaves the backslash before a pipe in the text.
      let skipped = 0;
      shown = text.replaceAll("\\|", (_, offset: number) => {
        const pos = cell.value.length + offset - skipped++;
        cell.marks.push({ from: pos, to: pos + 1, tag: "escape", open: "\\", close: "" });
        return "|";
      });
    }
    out.push(shown);
    cell.value += shown;
  };
  let at = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from >= to) break;
    if (child.to <= from) continue;
    words(at, child.from);
    at = child.to;
    const tag = tags[child.name];
    if (tag || child.name === "Image") {
      const address = child.getChild("URL");
      let start = child.firstChild!.to;
      // A link's closing bracket, destination and optional title are kept together verbatim.
      let end = child.getChildren("LinkMark")[1]?.from ?? child.lastChild!.from;
      if (tag === "code" && /^ .*\S.* $/.test(state.sliceDoc(start, end))) {
        // These spaces separate a backtick in the code from the backticks around it.
        start++;
        end--;
      }
      const mark = {
        from: cell.value.length, to: 0, tag: tag ?? "image",
        open: state.sliceDoc(child.from, start), close: state.sliceDoc(end, child.to),
      };
      cell.marks.push(mark);
      const kids = pieces(state, child, start, end, cell);
      mark.to = cell.value.length;
      if (tag) out.push({ tag, href: address ? state.sliceDoc(address.from, address.to) : undefined, kids });
      else out.push(...kids);
    } else if (child.name === "URL") {
      const href = state.sliceDoc(child.from, child.to);
      cell.value += href;
      if (node.name === "Autolink") out.push(href);
      else out.push({ tag: "a", href, kids: [href] });
    } else if (child.name === "Escape") {
      const pos = cell.value.length;
      cell.marks.push({ from: pos, to: pos + 1, tag: "escape", open: "\\", close: "" });
      words(child.from + 1, child.to);
    } else {
      out.push(...pieces(state, child, child.from, child.to, cell));
    }
  }
  words(at, to);
  return out;
}

/** A row's cells, with an empty one wherever two bars stand together. */
function cells(state: EditorState, row: SyntaxNode): Cell[] {
  const out: Cell[] = [];
  const start = state.doc.lineAt(row.from).from;
  let afterPipe = -1;
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableCell") {
      const text = state.sliceDoc(child.from, child.to).replace(/[ \t]+$/, "");
      const cell: Cell = { text, offset: child.from - start, pieces: [], value: "", marks: [] };
      cell.pieces = pieces(state, child, child.from, child.from + text.length, cell);
      out.push(cell);
      afterPipe = -1;
    } else if (child.name === "TableDelimiter") {
      if (afterPipe >= 0) {
        const offset = Math.floor((afterPipe + child.from) / 2) - start;
        out.push({ text: "", offset, pieces: [], value: "", marks: [] });
      }
      afterPipe = child.to;
    }
  }
  return out;
}

export function readTable(state: EditorState, node: SyntaxNode): Table | null {
  const header = node.getChild("TableHeader");
  const rule = node.getChild("TableDelimiter");
  if (!header || !rule) return null;
  const rules = state
    .sliceDoc(rule.from, rule.to)
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);
  return {
    rules,
    align: rules.map((part) => (part.startsWith(":") && part.endsWith(":") ? "center" : part.endsWith(":") ? "right" : part.startsWith(":") ? "left" : "")),
    head: cells(state, header),
    rows: node.getChildren("TableRow").map((row) => cells(state, row)),
  };
}

/** Tells the tables whether the editor is being typed in: while it is not, none shows its markdown. */
const setFocused = StateEffect.define<boolean>();

/** Keep a table visible when opening a file, even on line one. Leave the source alone while typing a
    new Markdown table or selecting a range of the underlying document. */
type Mode = "read" | "source" | "find" | ActiveCell;

/** Find works on the file. Translate a hit in visible words to a selection inside the rendered cell.
    A hit in a hidden destination or in the rule still needs the file's source. */
function matchCell(state: EditorState, from: number, table: Table): ActiveCell | null {
  const hit = state.selection.main;
  const line = state.doc.lineAt(hit.from);
  const n = line.number - state.doc.lineAt(from).number;
  const cells = n ? table.rows[n - 2] : table.head;
  if (!cells) return null;
  const col = cells.findIndex((cell) => line.from + cell.offset <= hit.from && line.from + cell.offset + cell.text.length >= hit.to);
  const cell = cells[col];
  if (!cell) return null;
  const offset = visibleOffset(cell, hit.from - line.from - cell.offset);
  const end = offset + hit.to - hit.from;
  if (offset < 0 || cell.value.slice(offset, end) !== state.sliceDoc(hit.from, hit.to)) return null;
  return { from, row: n ? n - 1 : 0, col, match: { from: offset, to: end, pending: searchPanelOpen(state) } };
}

type Display = { set: DecorationSet; source: SyntaxNode | null };

function drawn(state: EditorState, mode: Mode, focused = true, previous?: DecorationSet): Display {
  const out: Range<Decoration>[] = [];
  let source: SyntaxNode | null = null;
  const selection = state.selection.ranges;
  syntaxTree(state).iterate({
    enter: (ref) => {
      if (ref.name === "Document") return true;
      // Only a table that stands on its own lines is drawn; one inside a list or a quote stays as markdown.
      if (ref.name !== "Table") return false;
      const touched = selection.some((r) => r.from <= ref.to && r.to >= ref.from);
      if (state.doc.lineAt(ref.from).from !== ref.from || state.doc.lineAt(ref.to).to !== ref.to) return false;
      const inside = selection.length === 1 && state.selection.main.from >= ref.from && state.selection.main.to <= ref.to;
      if (focused && mode === "source" && touched) {
        if (inside) source = ref.node;
        return false;
      }
      // Moving the caret or changing an unrelated paragraph doesn't require parsing every cell again.
      const text = state.sliceDoc(ref.from, ref.to);
      let table: Table | null = null;
      previous?.between(ref.from, ref.from, (start, _end, decoration) => {
        const widget = decoration.spec.widget as TableView;
        if (start === ref.from && widget.source === text) table = widget.table;
      });
      table ??= readTable(state, ref.node);
      if (table) {
        let active: ActiveCell | null = typeof mode === "object" && mode.from === ref.from ? mode : null;
        if (mode === "find" && touched) {
          active = matchCell(state, ref.from, table);
          if (!active && focused) {
            if (inside) source = ref.node;
            return false;
          }
        }
        const widget = new TableView(table, text, active);
        out.push(Decoration.replace({ widget, block: true }).range(ref.from, ref.to));
      }
      return false;
    },
  });
  return { set: Decoration.set(out), source };
}

const sourceStart = Decoration.line({ class: "doc-table-source" });

const tables = StateField.define<{ focused: boolean; mode: Mode } & Display>({
  create: (state) => ({ focused: true, mode: "read", ...drawn(state, "read") }),
  update(value, tr) {
    let { focused, mode } = value;
    if (tr.docChanged || tr.selection) {
      const leaving = typeof mode === "object" && (tr.docChanged || tr.isUserEvent("select.pointer") && tr.newSelection.main.empty);
      mode = leaving ? "read" : "source";
      if (tr.isUserEvent("select.search") && tr.newSelection.ranges.length === 1) mode = "find";
      // Undoing a source edit from a rendered cell should stay in the table, and vice versa.
      if (typeof value.mode === "object" && (tr.isUserEvent("undo") || tr.isUserEvent("redo"))) {
        const { from } = value.mode;
        const node = syntaxTree(tr.state).topNode.getChildren("Table").find((node) => node.from === from);
        if (node && from <= tr.newSelection.main.head && tr.newSelection.main.head <= node.to) {
          mode = cellAtCursor(tr.state, node) ?? "read";
        }
      }
    }
    for (const effect of tr.effects) {
      if (effect.is(setFocused)) focused = effect.value;
      if (effect.is(selectCell)) {
        mode = effect.value ?? "read";
        if (mode === "source") focused = true;
      }
      if (effect.is(moveCell)) mode = typeof value.mode === "object" ? effect.value.after : value.source ? "source" : "read";
    }
    const closedFind = mode === "find" && searchPanelOpen(tr.startState) && !searchPanelOpen(tr.state);
    if (!closedFind && focused === value.focused && mode === value.mode && !tr.docChanged && !tr.selection &&
        syntaxTree(tr.startState) === syntaxTree(tr.state)) return value;
    return { focused, mode, ...drawn(tr.state, mode, focused, value.set) };
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.set),
    EditorView.decorations.from(field, ({ source }) => source ? Decoration.set(sourceStart.range(source.from)) : Decoration.none),
  ],
});

/** CodeMirror can remove offscreen lines. Keep the switch outside the text so it is still reachable
    when the first row of a long table has scrolled out of view. */
const sourceSwitch = ViewPlugin.define((view) => {
  const button = rawSwitch(true, () => showTable(view));
  const place = () => {
    if (!view.state.field(tables).source) {
      button.remove();
      return;
    }
    view.requestMeasure({
      key: button,
      read(view) {
        const { source } = view.state.field(tables);
        if (!source) return null;
        const frame = view.dom.getBoundingClientRect();
        const clip = view.scrollDOM.getBoundingClientRect();
        const first = view.coordsAtPos(source.from);
        if (view.documentTop + view.lineBlockAt(source.to).bottom < clip.top ||
            view.documentTop + view.lineBlockAt(source.from).top > clip.bottom) return null;
        const left = view.contentDOM.getBoundingClientRect().left + parseFloat(getComputedStyle(view.contentDOM).paddingLeft);
        return { left: left - frame.left, top: Math.max(clip.top + 3, (first?.top ?? 0) - 40) - frame.top };
      },
      write(pos) {
        if (!pos) return button.remove();
        button.style.left = pos.left + "px";
        button.style.top = pos.top + "px";
        if (!button.isConnected) view.dom.append(button);
      },
    });
  };
  view.scrollDOM.addEventListener("scroll", place);
  return {
    update: place,
    destroy() {
      view.scrollDOM.removeEventListener("scroll", place);
      button.remove();
    },
  };
});

/** Return to the cell containing the cursor, even after edits to the table's shape. */
function cellAtCursor(state: EditorState, source: SyntaxNode): ActiveCell | null {
  const table = readTable(state, source);
  if (!table) return null;
  const cursor = state.selection.main;
  const line = state.doc.lineAt(cursor.head);
  const row = Math.max(0, line.number - state.doc.lineAt(source.from).number - 1);
  const cells = row ? table.rows[row - 1]! : table.head;
  const col = Math.max(0, cells.findLastIndex((cell) => line.from + cell.offset <= cursor.head));
  const target: ActiveCell = { from: source.from, row, col };
  const cell = cells[col];
  if (cell) {
    const start = line.from + cell.offset;
    const from = visibleOffset(cell, cursor.from - start);
    const to = visibleOffset(cell, cursor.to - start);
    target.match = { from, to, pending: false };
  }
  return target;
}

function showTable(view: EditorView) {
  const { source } = view.state.field(tables);
  const target = source && cellAtCursor(view.state, source);
  if (!target) return false;
  view.dispatch({
    selection: { anchor: target.from },
    effects: selectCell.of(target),
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
  });
  return true;
}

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

/** Move from the surrounding prose into the first or last row, including a table at a file boundary. */
function enterTable(view: EditorView, backwards: boolean, vertical: boolean) {
  const { state } = view;
  const cursor = state.selection.main;
  if (!cursor.empty) return false;
  const line = state.doc.lineAt(cursor.head);
  const edge = vertical ? (backwards ? line.from : line.to) : cursor.head;
  const next = edge + (backwards ? -1 : 1);
  let target: Target | undefined;
  state.field(tables).set.between(Math.max(0, edge - 1), Math.min(state.doc.length, edge + 1), (from, to, decoration) => {
    const boundary = backwards ? to : from;
    if (boundary !== next && boundary !== cursor.head) return;
    const { table } = decoration.spec.widget as TableView;
    const row = backwards ? table.rows.length : 0;
    const col = backwards && !vertical ? columns(table) - 1 : 0;
    target = { from, row, col };
  });
  if (!target) return false;
  // An arrow on a wrapped line might still have another line of prose to go.
  if (vertical && edge !== cursor.head && state.doc.lineAt(view.moveVertically(cursor, !backwards).head).number === line.number) return false;
  view.dispatch({
    selection: { anchor: target.from },
    effects: selectCell.of(target),
    annotations: isolateHistory.of("after"),
    scrollIntoView: true,
  });
  return true;
}

export const tablePreview: Extension = [
  tables,
  sourceSwitch,
  EditorView.scrollMargins.of((view) => view.state.field(tables).source ? { top: 40 } : null),
  keymap.of([
    { key: "Escape", run: (view) => !searchPanelOpen(view.state) && showTable(view) },
    { key: "ArrowRight", run: (view) => enterTable(view, false, false) },
    { key: "ArrowLeft", run: (view) => enterTable(view, true, false) },
    { key: "ArrowDown", run: (view) => enterTable(view, false, true) },
    { key: "ArrowUp", run: (view) => enterTable(view, true, true) },
  ]),
  // A block at a file boundary has no editable line on its outer side. Create that paragraph only
  // when someone actually types there, so leaving a table with Escape never changes the file.
  EditorView.domEventHandlers({
    keydown(event, view) {
      if (event.key.length !== 1 || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return false;
      const { state } = view;
      const { empty, head } = state.selection.main;
      if (!empty || (head !== 0 && head !== state.doc.length)) return false;
      let boundary = false;
      state.field(tables).set.between(head, head, (from, to) => { boundary = from === head || to === head; });
      if (!boundary) return false;
      const insert = head ? "\n\n" + event.key : event.key + "\n\n";
      view.dispatch({
        changes: { from: head, insert },
        selection: { anchor: head ? head + insert.length : 1 },
        scrollIntoView: true,
        userEvent: "input.type",
      });
      return true;
    },
  }),
  EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
  // Undo can take us past the table edits and back to typing in the surrounding text.
  EditorView.updateListener.of(({ view, state, startState }) => {
    if (typeof startState.field(tables).mode !== "object" || typeof state.field(tables).mode === "object") return;
    if (document.activeElement === document.body || document.activeElement?.closest(".doc-table-view")) {
      view.focus();
    }
  }),
  // CodeMirror sees the entire table as one block. Scroll to the cell once it has measured the block.
  EditorView.scrollHandler.of((view) => {
    const cell = view.contentDOM.querySelector(".doc-table-view .doc-cell-active");
    if (!cell) return false;
    cell.scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  }),
  // Undoing a removal brings back the selected cell without reopening a table the person has left.
  invertedEffects.of((tr) => {
    const change = tr.effects.find((effect) => effect.is(moveCell));
    if (!change) return [];
    const { before, after } = change.value;
    return [moveCell.of({ before: after, after: before })];
  }),
];
