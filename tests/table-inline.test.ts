import { markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { expect, test } from "bun:test";
import { readTable } from "../web/table.ts";
import { changeTable } from "../web/table-edit.ts";
import { editWords, formatWords, sourceOffset, visibleOffset } from "../web/table-inline.ts";

function read(text: string) {
  const state = EditorState.create({ doc: "| Walk | Day |\n|---|---|\n| " + text + " | Sun |", extensions: [markdownLanguage] });
  const table = readTable(state, syntaxTree(state).topNode.getChild("Table")!)!;
  return { state, table, cell: table.rows[0]![0]! };
}

function replace(original: string, value: string) {
  const { state, table, cell } = read(original);
  const edit = changeTable(state.doc, table, { from: 0, row: 1, col: 0 }, { text: editWords(cell, value) })!;
  const next = state.update({ changes: edit.changes }).state;
  const row = readTable(next, syntaxTree(next).topNode.getChild("Table")!)!.rows[0]!;
  expect(row.map((c) => c.value)).toEqual([value, "Sun"]);
  return row[0]!.text;
}

test("the caret counts visible words, skipping punctuation, link destinations and titles", () => {
  const raw = "Try [**East** ridge](walk.md \"Map\") or _lake_";
  const { cell } = read(raw);
  expect(cell.value).toBe("Try East ridge or lake");
  expect(editWords(cell, cell.value)).toBe(raw);
  expect(replace(raw, "Try West ridge or lake")).toBe(raw.replace("East", "West"));
  expect(replace(raw, "Try East ridge or forest")).toBe(raw.replace("lake", "forest"));
});

test("Raw maps selections through nested formatting, hidden destinations and escaped pipes", () => {
  const { cell } = read("A [**lake**](map.md) by `a\\|b` or c\\|d");
  expect(cell.value).toBe("A lake by a|b or c|d");
  expect(cell.text.slice(sourceOffset(cell, 2, false), sourceOffset(cell, 6, true))).toBe("lake");
  expect(visibleOffset(cell, cell.text.indexOf("map.md"))).toBe(6);
  expect(sourceOffset(cell, cell.value.indexOf("b or"), false)).toBe(cell.text.indexOf("b`"));
  for (let i = 0; i <= cell.value.length; i++) {
    expect(visibleOffset(cell, sourceOffset(cell, i, false))).toBe(i);
  }
});

test("typing over a formatted label keeps the whole replacement inside the original marks", () => {
  const { cell } = read("The [**Lake**](trip.md) walk");
  const range = { from: 4, to: 8 };
  for (const typed of ["B", "Big", "Big lake"]) {
    expect(editWords(cell, "The " + typed + " walk", 4 + typed.length, range)).toBe("The [**" + typed + "**](trip.md) walk");
  }
  expect(replace("**North**", "West gate")).toBe("**West gate**");
  expect(replace("~~old~~", "new")).toBe("~~new~~");
  expect(replace("[Old][label]", "New")).toBe("[New][label]");
  expect(replace("[Old](notes.md)", "")).toBe("");
});

test("literal punctuation, an escaped pipe and repeated characters stay in their own cell", () => {
  expect(replace("a \\| b", "a | c")).toBe("a \\| c");
  expect(replace("old", "a | *b* [c] \\ d")).toBe("a \\| \\*b\\* \\[c\\] \\\\ d");
  expect(replace("**ridge**", "🌳 | 森")).toBe("**🌳 \\| 森**");
  const { cell } = read("a[aa](walk.md)a");
  expect(editWords(cell, "aaa", 0)).toBe("[aa](walk.md)a");
  expect(editWords(cell, "aaa", 2)).toBe("a[a](walk.md)a");
});

test("code keeps its style and uses a long enough delimiter for typed backticks", () => {
  expect(replace("`old`", "a | b")).toBe("`a \\| b`");
  expect(replace("`old`", "a`b")).toBe("``a`b``");
  expect(replace("`old`", "`text`")).toBe("`` `text` ``");
  expect(replace("See `one\\|two`", "Try one|two")).toBe("Try `one\\|two`");
});

test("editing visible words leaves an empty image label and its address intact", () => {
  expect(replace("See ![](hills.png) route", "Take  route")).toBe("Take ![](hills.png) route");
});

test("bold and italic toggle around a selection while retaining links", () => {
  const { cell } = read("A [lake](lake.md) walk");
  const bold = formatWords(cell, 2, 6, "strong");
  expect(bold).toBe("A **[lake](lake.md)** walk");
  expect(formatWords(read(bold).cell, 2, 6, "strong")).toBe(cell.text);
  expect(formatWords(cell, 7, 11, "em")).toBe("A [lake](lake.md) *walk*");
});
