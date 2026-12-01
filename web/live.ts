/* The live preview: the markdown is drawn as it reads, and the characters that make it (the #, the **, a
   link's address) show only where the cursor is, so they can be edited in place. */

import { syntaxTree } from "@codemirror/language";
import type { EditorState, Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { isDrawn } from "./table.ts";

type Span = { from: number; to: number };

/** Where a picture named with a relative path is looked for: the address of the folder the file is in. */
let pictureBase = "";
export function setPictureBase(base: string) {
  pictureBase = base;
}

function pictureAddress(src: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//")) return src;
  if (!pictureBase) return src;
  // A path from the top of the disk keeps only the base's scheme and host.
  if (src.startsWith("/")) return pictureBase.replace(/^([a-z]+:\/\/[^/]*).*$/, "$1") + src;
  return pictureBase + src.replace(/^\.\//, "");
}

class Bullet extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "doc-bullet";
    el.textContent = "•";
    return el;
  }
}

class Rule extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "doc-rule";
    return el;
  }
}

/** A task's box. A press on it ticks or clears the task in the text, without moving the cursor there. */
class Checkbox extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: Checkbox) {
    return other.checked === this.checked;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "doc-check";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.setAttribute("aria-label", "Done");
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("click", (event) => {
      event.preventDefault();
      const line = view.state.doc.lineAt(view.posAtDOM(wrap));
      const found = /\[([ xX])\]/.exec(line.text);
      if (!found) return;
      const at = line.from + found.index + 1;
      view.dispatch({ changes: { from: at, to: at + 1, insert: found[1] === " " ? "x" : " " } });
    });
    wrap.append(box);
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

class Picture extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(other: Picture) {
    return other.src === this.src && other.alt === this.alt;
  }
  toDOM(view: EditorView) {
    const el = document.createElement("img");
    el.className = "doc-picture";
    el.alt = this.alt;
    el.src = pictureAddress(this.src);
    el.addEventListener("load", () => view.requestMeasure());
    return el;
  }
}

const hidden = Decoration.replace({});
const marks = new Map<string, Decoration>();
function mark(cls: string): Decoration {
  let found = marks.get(cls);
  if (!found) marks.set(cls, (found = Decoration.mark({ class: cls })));
  return found;
}

const inline: Record<string, { cls: string; mark: string }> = {
  Emphasis: { cls: "doc-em", mark: "EmphasisMark" },
  StrongEmphasis: { cls: "doc-strong", mark: "EmphasisMark" },
  Strikethrough: { cls: "doc-strike", mark: "StrikethroughMark" },
  InlineCode: { cls: "doc-code-inline", mark: "CodeMark" },
};

/** Every decoration for the given parts of the text. `focused` is false while the editor is not being typed
    in: then nothing shows its markdown. */
export function build(state: EditorState, visible: readonly Span[], focused: boolean): DecorationSet {
  const out: Range<Decoration>[] = [];
  const lines = new Map<number, { cls: string[]; style: string }>();
  const seen = new Set<string>();
  const doc = state.doc;
  const selection = state.selection.ranges;

  const touches = (from: number, to: number) => focused && selection.some((r) => r.from <= to && r.to >= from);
  const lineTouched = (pos: number) => {
    const line = doc.lineAt(pos);
    return touches(line.from, line.to);
  };
  const lineClass = (pos: number, cls: string, style = "") => {
    const from = doc.lineAt(pos).from;
    let entry = lines.get(from);
    if (!entry) lines.set(from, (entry = { cls: [], style: "" }));
    if (!entry.cls.includes(cls)) entry.cls.push(cls);
    if (style) entry.style = style;
  };
  const hide = (from: number, to: number) => {
    if (to > from) out.push(hidden.range(from, to));
  };
  const show = (from: number, to: number, cls = "doc-mark") => {
    if (to > from) out.push(mark(cls).range(from, to));
  };
  /** Shows a piece of markdown where the cursor is, and hides it everywhere else. */
  const syntax = (from: number, to: number, shown: boolean) => (shown ? show(from, to) : hide(from, to));
  const spaceAfter = (pos: number) => (doc.sliceString(pos, pos + 1) === " " ? pos + 1 : pos);
  const eachLine = (from: number, to: number, run: (lineFrom: number, first: boolean, last: boolean) => void) => {
    const firstLine = doc.lineAt(from).number;
    const lastLine = doc.lineAt(to).number;
    for (let n = firstLine; n <= lastLine; n++) run(doc.line(n).from, n === firstLine, n === lastLine);
  };

  const listItem = (node: SyntaxNode) => {
    const bullet = node.getChild("ListMark");
    if (!bullet) return;
    const line = doc.lineAt(bullet.from);
    const before = doc.sliceString(line.from, bullet.from);
    const plain = /^[ \t]*$/.test(before);
    const ordered = node.parent?.name === "OrderedList";
    const box = node.getChild("Task")?.getChild("TaskMarker") ?? null;

    let indent = 0;
    for (const ch of before) indent += ch === "\t" ? 4 : 1;
    const indentEm = plain ? indent * 0.7 : 0;
    const markEm = box ? 1.6 : ordered ? (bullet.to - bullet.from) * 0.6 + 0.3 : 1.2;
    if (plain && before) out.push(Decoration.mark({ class: "doc-indent", attributes: { style: `width:${indentEm}em` } }).range(line.from, bullet.from));

    if (box) {
      const checked = /x/i.test(doc.sliceString(box.from, box.to));
      if (checked) lineClass(line.from, "doc-done");
      if (touches(bullet.from, box.to)) {
        show(bullet.from, bullet.to);
        show(box.from, box.to);
      } else {
        out.push(Decoration.replace({ widget: new Checkbox(checked) }).range(bullet.from, box.to));
      }
    } else if (ordered) {
      out.push(Decoration.mark({ class: "doc-number", attributes: { style: `width:${markEm}em` } }).range(bullet.from, bullet.to));
    } else if (touches(bullet.from, bullet.to)) {
      show(bullet.from, bullet.to);
    } else {
      out.push(Decoration.replace({ widget: new Bullet() }).range(bullet.from, bullet.to));
    }

    // A long item wraps under its own words, not under its bullet.
    if (plain) {
      const hang = (indentEm + markEm + 0.28).toFixed(2);
      lineClass(line.from, "doc-item", `padding-left:calc(var(--doc-line-pad) + ${hang}em);text-indent:-${hang}em`);
    }
  };

  const link = (node: SyntaxNode): boolean => {
    const brackets = node.getChildren("LinkMark");
    const address = node.getChild("URL");
    const open = brackets[0];
    const close = brackets[1];
    if (!open || !close || (!address && !node.getChild("LinkLabel"))) return true;
    const shown = touches(node.from, node.to);
    syntax(open.from, open.to, shown);
    syntax(close.from, node.to, shown);
    if (close.from > open.to) {
      const href = address ? doc.sliceString(address.from, address.to) : "";
      out.push(Decoration.mark({ class: "doc-link", attributes: href ? { "data-href": href } : {} }).range(open.to, close.from));
    }
    return true;
  };

  const picture = (node: SyntaxNode) => {
    const address = node.getChild("URL");
    if (!address) return;
    const brackets = node.getChildren("LinkMark");
    const alt = brackets[0] && brackets[1] ? doc.sliceString(brackets[0].to, brackets[1].from) : "";
    const widget = new Picture(doc.sliceString(address.from, address.to), alt);
    if (touches(node.from, node.to)) {
      show(node.from, node.to);
      out.push(Decoration.widget({ widget, side: 1 }).range(node.to));
    } else {
      out.push(Decoration.replace({ widget }).range(node.from, node.to));
    }
  };

  const fenced = (node: SyntaxNode) => {
    const shown = touches(node.from, node.to);
    const fences = node.getChildren("CodeMark");
    const opening = fences[0];
    const closing = fences.length > 1 ? fences[fences.length - 1] : undefined;
    const firstLine = doc.lineAt(node.from);
    const lastLine = doc.lineAt(node.to);
    eachLine(node.from, node.to, (from, first, last) => {
      lineClass(from, "doc-code");
      if (first) lineClass(from, "doc-code-first");
      if (last) lineClass(from, "doc-code-last");
    });
    if (opening) {
      syntax(opening.from, firstLine.to, shown);
      if (!shown) lineClass(firstLine.from, "doc-fence");
    }
    if (closing && doc.lineAt(closing.from).number !== firstLine.number) {
      syntax(closing.from, closing.to, shown);
      if (!shown) lineClass(lastLine.from, "doc-fence");
    }
  };

  const tree = syntaxTree(state);
  for (const part of visible) {
    tree.iterate({
      from: part.from,
      to: part.to,
      enter: (ref) => {
        const name = ref.name;
        if (name === "Document" || name === "Paragraph" || name === "BulletList" || name === "OrderedList") return true;
        const key = `${ref.type.id}:${ref.from}:${ref.to}`;
        if (seen.has(key)) return false;
        seen.add(key);
        const node = ref.node;

        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          lineClass(node.from, `doc-h${heading[1]}`);
          const shown = lineTouched(node.from);
          for (const hash of node.getChildren("HeaderMark")) {
            if (hash.from === node.from) syntax(hash.from, Math.min(spaceAfter(hash.to), node.to), shown);
            else syntax(doc.sliceString(hash.from - 1, hash.from) === " " ? hash.from - 1 : hash.from, hash.to, shown);
          }
          return true;
        }
        const setext = /^SetextHeading(\d)$/.exec(name);
        if (setext) {
          const underline = node.getChild("HeaderMark");
          eachLine(node.from, underline ? underline.from - 1 : node.to, (from) => lineClass(from, `doc-h${setext[1]}`));
          if (underline) show(underline.from, underline.to);
          return true;
        }

        const style = inline[name];
        if (style) {
          const shown = touches(node.from, node.to);
          out.push(mark(style.cls).range(node.from, node.to));
          for (const m of node.getChildren(style.mark)) syntax(m.from, m.to, shown);
          return true;
        }

        switch (name) {
          case "Blockquote":
            eachLine(node.from, node.to, (from) => lineClass(from, "doc-quote"));
            return true;
          case "QuoteMark":
            syntax(node.from, spaceAfter(node.to), lineTouched(node.from));
            return false;
          case "ListItem":
            listItem(node);
            return true;
          case "FencedCode":
            fenced(node);
            return false;
          case "CodeBlock":
            eachLine(node.from, node.to, (from, first, last) => {
              lineClass(from, "doc-code");
              if (first) lineClass(from, "doc-code-first");
              if (last) lineClass(from, "doc-code-last");
            });
            return false;
          case "Table":
            // A table drawn as a grid has no lines of its own; as markdown, its lines are set in fixed width.
            if (!isDrawn(state, node.from)) eachLine(node.from, node.to, (from) => lineClass(from, "doc-table"));
            return false;
          case "HorizontalRule":
            if (lineTouched(node.from)) show(node.from, node.to);
            else out.push(Decoration.replace({ widget: new Rule() }).range(node.from, node.to));
            return false;
          case "Link":
            return link(node);
          case "Image":
            picture(node);
            return false;
          case "Autolink": {
            const address = node.getChild("URL");
            const shown = touches(node.from, node.to);
            for (const m of node.getChildren("LinkMark")) syntax(m.from, m.to, shown);
            if (address) {
              const href = doc.sliceString(address.from, address.to);
              out.push(Decoration.mark({ class: "doc-link", attributes: { "data-href": href } }).range(address.from, address.to));
            }
            return false;
          }
          case "URL": {
            // An address written out on its own; the ones inside links and pictures are handled with those.
            if (node.parent?.name === "Link") return false;
            const href = doc.sliceString(node.from, node.to);
            out.push(Decoration.mark({ class: "doc-link", attributes: { "data-href": href } }).range(node.from, node.to));
            return false;
          }
          case "Escape":
            if (!touches(node.from, node.to)) hide(node.from, node.from + 1);
            return false;
          case "HTMLBlock":
          case "HTMLTag":
          case "Comment":
          case "CommentBlock":
          case "LinkReference":
            show(node.from, node.to);
            return false;
        }
        return true;
      },
    });
  }

  for (const [from, entry] of lines) {
    out.push(Decoration.line({ class: entry.cls.join(" "), attributes: entry.style ? { style: entry.style } : undefined }).range(from));
  }
  return Decoration.set(out, true);
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view.state, view.visibleRanges, view.hasFocus);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        update.focusChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = build(update.view.state, update.view.visibleRanges, update.view.hasFocus);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
