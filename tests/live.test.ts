/* What the live preview shows: the markdown's own characters are hidden, except where the cursor is. */

import { markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { expect, test } from "bun:test";
import { syntaxTree } from "@codemirror/language";
import { build, pictureTags } from "../web/live.ts";
import { readTable } from "../web/table.ts";

/** The text as it reads with the cursor at `cursor` (or with the editor not in use, when there is none):
    hidden characters left out, and each widget named in brackets. */
function shown(text: string, cursor?: number): string {
  const state = EditorState.create({ doc: text, selection: { anchor: cursor ?? 0 }, extensions: [markdownLanguage] });
  ensureSyntaxTree(state, text.length, 5000);
  const set = build(state, [{ from: 0, to: text.length }], cursor !== undefined);
  let out = "";
  let at = 0;
  const walk = set.iter();
  for (; walk.value; walk.next()) {
    const spec = walk.value.spec as { widget?: object };
    if (walk.from === walk.to && !spec.widget) continue; // a line's class
    if (walk.value.spec.class) continue; // a mark: the text under it stays
    if (walk.from < at) continue;
    out += text.slice(at, walk.from);
    if (spec.widget) out += `[${spec.widget.constructor.name}]`;
    at = walk.to;
  }
  return out + text.slice(at);
}

test("a heading hides its hashes until the cursor is on its line", () => {
  const text = "## To pack\n\nwords";
  expect(shown(text, text.length)).toBe("To pack\n\nwords");
  expect(shown(text, 5)).toBe(text);
});

test("bold, italic, code and strikethrough hide their marks away from the cursor", () => {
  const text = "a **b** and *c* and `d` and ~~e~~ end";
  expect(shown(text, text.length)).toBe("a b and c and d and e end");
  expect(shown(text, 4)).toBe("a **b** and c and d and e end");
});

test("a link shows only its words, and its address where the cursor is", () => {
  const text = "see [the map](https://example.net/map) now";
  expect(shown(text, 0)).toBe("see the map now");
  expect(shown(text, 8)).toBe(text);
});

test("a task is a checkbox, a bullet is a dot, and a rule is a line", () => {
  expect(shown("- [ ] stove\n- [x] tent\n\nend", 27)).toBe("[Checkbox] stove\n[Checkbox] tent\n\nend");
  expect(shown("- one\n- two\n\nend", 15)).toBe("[Bullet] one\n[Bullet] two\n\nend");
  expect(shown("above\n\n---\n\nend", 0)).toBe("above\n\n[Rule]\n\nend");
});

test("a code block hides its fences until the cursor is inside it", () => {
  const text = "```sh\nls\n```\n\nend";
  expect(shown(text, text.length)).toBe("\nls\n\n\nend");
  expect(shown(text, 7)).toBe(text);
});

test("a quote hides its > on the lines the cursor is not on", () => {
  const text = "> one\n> two\n\nend";
  expect(shown(text, text.length)).toBe("one\ntwo\n\nend");
  expect(shown(text, 3)).toBe("> one\ntwo\n\nend");
});

test("a picture stands in for its markdown", () => {
  expect(shown("![a cat](cat.png)\n\nend", 20)).toBe("[Picture]\n\nend");
});

test("nothing shows its markdown while the editor is not in use", () => {
  expect(shown("# Title")).toBe("Title");
});

test("a table is read into its cells, with their bold, code and links", () => {
  const text = "| Command | Does |\n|---|:-:|\n| `make sim` | **Builds** it |\n| x || [y](https://example.net) |";
  const state = EditorState.create({ doc: text, extensions: [markdownLanguage] });
  ensureSyntaxTree(state, text.length, 5000);
  const table = readTable(state, syntaxTree(state).topNode.getChild("Table")!)!;
  expect(table.align).toEqual(["", "center"]);
  expect(table.head.map((cell) => cell.pieces)).toEqual([["Command"], ["Does"]]);
  expect(table.rows[0]!.map((cell) => cell.pieces)).toEqual([
    [{ tag: "code", href: undefined, kids: ["make sim"] }],
    [{ tag: "strong", href: undefined, kids: ["Builds"] }, " it"],
  ]);
  expect(table.rows[1]!.map((cell) => cell.pieces)).toEqual([["x"], [], [{ tag: "a", href: "https://example.net", kids: ["y"] }]]);
});

test("an <img> tag is read with its address and its size", () => {
  const tags = pictureTags(`<p align="center"><img src="shots/a b.png" alt='One &amp; two' width="300"> <img width=50% src=b.png><img alt="none"></p>`);
  expect(tags.map(({ src, alt, width, height }) => ({ src, alt, width, height }))).toEqual([
    { src: "shots/a b.png", alt: "One & two", width: "300px", height: "" },
    { src: "b.png", alt: "", width: "50%", height: "" },
  ]);
  expect(pictureTags(`<img src="c.png" height="40" style="width: 12em">`)[0]).toMatchObject({ width: "12em", height: "40px" });
});
