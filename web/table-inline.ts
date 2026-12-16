/* Edits use the positions of the words on screen. Only the Markdown file contains the surrounding
   punctuation, link destinations and titles. */

import type { Cell, Mark } from "./table.ts";

/** Translate a selection between a rendered cell and its Markdown. Keep the ends of a selected
    label inside its brackets, and put a caret in a hidden destination at the end of the label. */
export function sourceOffset(cell: Cell, pos: number, end = false) {
  // A cell can still show trailing spaces that aren't part of its Markdown value.
  if (pos >= cell.value.length) {
    pos = cell.value.length;
    end = true;
  }
  let offset = pos;
  for (const mark of cell.marks) {
    if (mark.from < pos || (!end && mark.from === pos)) offset += mark.open.length;
    if (mark.to < pos || (!end && mark.to === pos)) offset += mark.close.length;
  }
  return offset;
}

export function visibleOffset(cell: Cell, offset: number) {
  const hidden = cell.marks.flatMap((m) => [{ at: m.from, size: m.open.length }, { at: m.to, size: m.close.length }]);
  for (const part of hidden.sort((a, b) => a.at - b.at)) {
    if (part.at > offset) break;
    offset = Math.max(part.at, offset - part.size);
  }
  return Math.min(cell.value.length, Math.max(0, offset));
}

/** Put the outer marks on first and close them last. Keep spaces outside emphasis markers. */
function markdown(value: string, marks: Mark[]): string {
  const open = new Map<number, string>();
  const close = new Map<number, string>();
  for (const mark of marks.sort((a, b) => a.from - b.from || b.to - a.to)) {
    let { from, to } = mark;
    if (from === to) {
      // An image with an empty label can sit between two visible words.
      open.set(from, (open.get(from) ?? "") + mark.open + mark.close);
      continue;
    }
    if (mark.tag === "strong" || mark.tag === "em" || mark.tag === "s") {
      while (from < to && /\s/.test(value[from]!)) from++;
      while (to > from && /\s/.test(value[to - 1]!)) to--;
    }
    if (from === to) continue;
    let left = mark.open, right = mark.close;
    if (mark.tag === "code") {
      const code = value.slice(from, to);
      const ticks = code.match(/`+/g) ?? [];
      const n = ticks.reduce((length, run) => Math.max(length, run.length + 1), left.trim().length);
      const pad = /^`|`$|^ .*\S.* $/.test(code) ? " " : "";
      left = "`".repeat(n) + pad;
      right = pad + "`".repeat(n);
    }
    open.set(from, (open.get(from) ?? "") + left);
    close.set(to, right + (close.get(to) ?? ""));
  }
  let text = "";
  for (let i = 0; i <= value.length; i++) text += (close.get(i) ?? "") + (open.get(i) ?? "") + (value[i] ?? "");
  return text;
}

/** For deletion, spelling corrections or a composition, find the changed range after the fact.
    The caret disambiguates repeated letters on either side of the edit. */
function difference(old: string, value: string, caret: number) {
  let from = 0;
  while (from < caret && from < old.length && old[from] === value[from]) from++;
  let to = old.length;
  const delta = value.length - old.length;
  while (to > from && to + delta > from && old[to - 1] === value[to + delta - 1]) to--;
  return { from, to };
}

export function editWords(cell: Cell | undefined, value: string, caret = value.length, range?: { from: number; to: number }): string {
  const old = cell?.value ?? "";
  if (old === value) return cell?.text ?? "";
  const { from, to } = range ?? difference(old, value, caret);
  const delta = value.length - old.length;
  const marks: Mark[] = [];
  for (const mark of cell?.marks ?? []) {
    const a = mark.from, b = mark.to;
    // When replacing a label, keep its destination. Removing the entire label removes the link too.
    if (from >= a && to <= b && mark.tag !== "escape" && (from !== to || (from > a && from < b) || a === 0 && b === old.length)) {
      if (a < b + delta) marks.push({ ...mark, to: b + delta });
    } else if (b <= from) {
      marks.push(mark);
    } else if (a >= to) {
      marks.push({ ...mark, from: a + delta, to: b + delta });
    } else if (a < from) {
      marks.push({ ...mark, to: from });
    } else if (b > to) {
      marks.push({ ...mark, from: to + delta, to: b + delta });
    }
  }
  // Characters typed in a visual cell are literal. Inline code already quotes its contents.
  const code = marks.some((m) => m.tag === "code" && m.from <= from && m.to >= to + delta);
  if (!code) {
    for (let i = from; i < to + delta; i++) {
      if ("\\|`*_~[]".includes(value[i]!)) marks.push({ tag: "escape", from: i, to: i + 1, open: "\\", close: "" });
    }
  }
  return markdown(value, marks);
}

export function formatWords(cell: Cell, from: number, to: number, tag: "strong" | "em"): string {
  const inside = cell.marks.find((m) => m.tag === tag && m.from <= from && m.to >= to);
  if (inside) return markdown(cell.value, cell.marks.filter((m) => m !== inside));
  // Keep nested markup whole if the selection crosses a link or another style.
  for (const mark of cell.marks) {
    if (mark.from >= to || mark.to <= from) continue;
    if (mark.tag === "code" && mark.from <= from && mark.to >= to) return cell.text;
    if (mark.from >= from || mark.to <= to) {
      from = Math.min(from, mark.from);
      to = Math.max(to, mark.to);
    }
  }
  const delimiter = tag === "strong" ? "**" : "*";
  return markdown(cell.value, [{ tag, from, to, open: delimiter, close: delimiter }, ...cell.marks]);
}
