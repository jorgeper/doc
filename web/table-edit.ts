/* Changes to a table are ordinary edits to the file. Inserting or taking out a column is the one
   operation that touches every line. */

import type { Text } from "@codemirror/state";
import type { Cell, Table } from "./table.ts";

export type Target = { from: number; row: number; col: number };
export type Action = "left" | "column" | "right" | "above" | "row" | "below";

export function columns(table: Table): number {
  return table.rows.reduce((n, row) => Math.max(n, row.length), table.head.length);
}

/** A pasted line break or an unescaped pipe mustn't turn one cell into several. */
export function cellText(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/\\.|\|/g, (part) => (part === "|" ? "\\|" : part));
}

function words(row: Cell[], width: number): string[] {
  return Array.from({ length: width }, (_, i) => row[i]?.text ?? "");
}

function line(row: string[]): string {
  return "| " + row.join(" | ") + " |";
}

/** Row zero is the header. The line of dashes under it stays out of the way of the cursor. */
export function changeTable(doc: Text, table: Table, at: Target, action: Action | { text: string }) {
  const { from, row, col } = at;
  const width = columns(table);
  const first = doc.lineAt(from).number;
  const here = doc.line(first + (row ? row + 1 : 0));
  const replace = (start: number, to: number, insert: string, r = row, c = col) => ({
    changes: { from: start, to, insert },
    target: { from, row: r, col: c },
  });
  const rules = table.rules.slice();
  while (rules.length < width) rules.push("---");
  if (typeof action === "object") {
    const original = row ? table.rows[row - 1]! : table.head;
    const cell = original[col];
    const text = cellText(action.text).replace(/^[ \t]+|[ \t]+$/g, "");
    if (text === (cell?.text ?? "")) return;
    if (cell) {
      const end = cell.offset + cell.text.length;
      const after = here.text.slice(end);
      // Keep the existing spacing. Never let a final backslash escape the next divider.
      if (here.text.slice(0, cell.offset).trimEnd().endsWith("|") && after.trimStart().startsWith("|")) {
        const space = text.endsWith("\\") && after.startsWith("|") ? " " : "";
        return replace(here.from + cell.offset, here.from + end, text + space);
      }
    }
    // A missing field or an optional outer pipe needs an explicit boundary, even if the cell is empty.
    const cells = words(original, cell ? original.length : width);
    cells[col] = text;
    if (!row && !cell) return replace(from, doc.line(first + 1).to, line(cells) + "\n|" + rules.join("|") + "|");
    return replace(here.from, here.to, line(cells));
  }

  if (action === "above" || action === "below") {
    const next = action === "above" ? row : row + 1;
    if (!next) return;
    const end = doc.line(first + next).to;
    return replace(end, end, "\n" + line(words([], width)), next);
  }
  if (action === "row") {
    if (!row) return;
    const remaining = table.rows.reduce((n, cells, i) => i + 1 === row ? n : Math.max(n, cells.length), table.head.length);
    return replace(here.from - 1, here.to, "", Math.min(row, table.rows.length - 1), Math.min(col, remaining - 1));
  }

  if (action === "column" && width === 1) return;
  const index = action === "right" ? col + 1 : col;
  const remove = action === "column";
  const adjust = (cells: string[], blank: string) => {
    if (remove) cells.splice(index, 1);
    else cells.splice(index, 0, blank);
    return cells;
  };
  const write = (cells: Cell[]) => line(adjust(words(cells, width), ""));
  const lines = [write(table.head), "|" + adjust(rules, "---").join("|") + "|", ...table.rows.map(write)];
  const last = doc.line(first + 1 + table.rows.length);
  return replace(from, last.to, lines.join("\n"), remove ? row : 0, remove ? Math.min(col, width - 2) : index);
}
