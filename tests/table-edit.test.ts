import { history, redo, undo } from "@codemirror/commands";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { EditorState, type Transaction } from "@codemirror/state";
import { expect, test } from "bun:test";
import { isDrawn, readTable, tablePreview } from "../web/table.ts";
import { type Action, cellText, changeTable } from "../web/table-edit.ts";
import { moveCell, selectCell } from "../web/table-view.ts";

const sample = "| Day | Walk | Miles |\n|:-----|:----:|-----:|\n| Sat | **Ridge** | 9 |\n| Sun | [Lake](lake.md) | 4 |";

function open(doc: string) {
  return EditorState.create({ doc, extensions: [markdownLanguage, history(), tablePreview] });
}

function edit(doc: string, row: number, col: number, action: Action | { text: string }) {
  const state = open(doc);
  const node = syntaxTree(state).topNode.getChild("Table")!;
  const table = readTable(state, node)!;
  const result = changeTable(state.doc, table, { from: node.from, row, col }, action);
  if (!result) return;
  const next = state.update({ changes: result.changes }).state;
  const after = readTable(next, syntaxTree(next).topNode.getChild("Table")!)!;
  return { doc: next.doc.toString(), table: after, at: result.target };
}

test("a cell edit leaves the rest of the line, the rule and the surrounding file alone", () => {
  const doc = "Before\n\n| a| b | c  |\n|:-|-:|:-:|\n  | a\\|b |  **old**   | [link](page) |\n\nAfter";
  const changed = edit(doc, 1, 1, { text: "*new*" })!;
  expect(changed.doc).toBe(doc.replace("**old**", "*new*"));
  expect(changed.at).toEqual({ from: 8, row: 1, col: 1 });
  expect(changed.table.rows[0]!.map((c) => c.text)).toEqual(["a\\|b", "*new*", "[link](page)"]);
});

test("pasting in one cell cannot split a row or escape the next divider", () => {
  expect(cellText("a|b\\|c\\\\|d\r\ne")).toBe("a\\|b\\|c\\\\\\|d e");
  const text = "one | two\nthree\\";
  const changed = edit("|a|b|\n|---|---|\n||keep|", 1, 0, { text })!;
  expect(changed.table.rows[0]!.map((c) => c.text)).toEqual(["one \\| two three\\", "keep"]);
  expect(edit(changed.doc, 1, 0, { text: "" })!.table.rows[0]!.map((c) => c.text)).toEqual(["", "keep"]);
});

test("clearing an outer cell still leaves a valid table without outer pipes in the original", () => {
  const changed = edit("Day | Miles\n:--- | ---:\nSat | 9", 0, 0, { text: "" })!;
  expect(changed.table.head.map((c) => c.text)).toEqual(["", "Miles"]);
  expect(changed.table.align).toEqual(["left", "right"]);
  expect(changed.doc.endsWith("\nSat | 9")).toBe(true);
});

test("short and extra rows keep their data, including when the missing cell is in the header", () => {
  const doc = "|A|B|\n|-|-:|\n|x|\n|y||extra|";
  expect(edit(doc, 1, 2, { text: "z" })!.table.rows[0]!.map((c) => c.text)).toEqual(["x", "", "z"]);
  expect(edit(doc, 0, 0, { text: "First" })!.doc).toBe(doc.replace("A", "First"));
  const changed = edit(doc, 0, 2, { text: "More" })!;
  expect(changed.table.head.map((c) => c.text)).toEqual(["A", "B", "More"]);
  expect(changed.table.rules).toEqual(["-", "-:", "---"]);
  expect(changed.table.rows[1]![2]!.text).toBe("extra");
  expect(edit(doc, 2, 2, "row")!.at).toEqual({ from: 0, row: 1, col: 1 });
});

test("the two row buttons insert at the chosen gap and focus the same column", () => {
  const doc = "Plan\n\n" + sample + "\n\nEnd";
  const above = edit(doc, 2, 1, "above")!;
  const below = edit(doc, 1, 1, "below")!;
  expect(above.doc).toBe(below.doc);
  expect(above.at).toEqual({ from: 6, row: 2, col: 1 });
  expect(above.table.rows[1]!.map((c) => c.text)).toEqual(["", "", ""]);
  expect(edit(above.doc, 2, 1, "row")!.doc).toBe(doc);
  expect(edit(sample, 2, 2, "below")!.doc).toBe(sample + "\n|  |  |  |");
});

test("inserting and removing columns moves alignment with the original cells", () => {
  const left = edit(sample, 2, 1, "left")!;
  const right = edit(sample, 1, 0, "right")!;
  expect(right.doc).toBe(left.doc);
  expect(left.at).toEqual({ from: 0, row: 0, col: 1 });
  expect(left.table.rules).toEqual([":-----", "---", ":----:", "-----:"]);
  expect(left.table.rows[1]!.map((c) => c.text)).toEqual(["Sun", "", "[Lake](lake.md)", "4"]);
  expect(edit(left.doc, 0, 1, "column")!.doc).toBe(sample);
  expect(edit(sample, 2, 2, "column")!.at.col).toBe(1);
});

test("the header and last column stay, even in an otherwise empty table", () => {
  const doc = "|  |\n|---|";
  for (const action of ["above", "row", "column"] as const) expect(edit(doc, 0, 0, action)).toBeUndefined();
  const first = edit(doc, 0, 0, "below")!;
  expect(first.doc).toBe(doc + "\n|  |");
  expect(edit(first.doc, 1, 0, "row")!.doc).toBe(doc);
});

test("opening and leaving do not edit the file, and structural changes use the document's undo history", () => {
  let state = open(sample);
  const at = { from: 0, row: 2, col: 1 };
  const dispatch = (tr: Transaction) => { state = tr.state; };
  expect(isDrawn(state, 0)).toBe(true);
  dispatch(state.update({ effects: selectCell.of(at) }));
  expect(isDrawn(state, 0)).toBe(true);
  expect(undo({ state, dispatch })).toBe(false);
  const table = readTable(state, syntaxTree(state).topNode.getChild("Table")!)!;
  const change = changeTable(state.doc, table, at, "row")!;
  dispatch(state.update({ changes: change.changes, effects: moveCell.of({ before: at, after: change.target }) }));
  const removed = state.doc.toString();
  expect(removed).not.toContain("Sun");
  expect(undo({ state, dispatch })).toBe(true);
  expect(state.doc.toString()).toBe(sample);
  expect(redo({ state, dispatch })).toBe(true);
  expect(state.doc.toString()).toBe(removed);
  dispatch(state.update({ effects: selectCell.of(null) }));
  expect(state.doc.toString()).toBe(removed);
});

test("a table typed as markdown stays editable at the end of its last line", () => {
  const state = open("").update({ changes: { from: 0, insert: sample }, selection: { anchor: sample.length } }).state;
  expect(isDrawn(state, 0)).toBe(false);
});
