/* The live preview: the markdown is drawn as it reads, and the characters that make it (the #, the **, a
   link's address) show only where the cursor is, so they can be edited in place. */

import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Range, StateEffect } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { isDrawn } from "./table.ts";

type Span = { from: number; to: number };

/** Where a picture named with a relative path is looked for: the address of the folder the file is in. */
let pictureBase = "";
export function setPictureBase(base: string) {
  pictureBase = base;
}

/** Whether a picture is named by a whole address (`https://…`, `data:…`) and not by a path. */
function isAddress(src: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//");
}

function pictureAddress(src: string): string {
  if (isAddress(src)) return src;
  if (!pictureBase) return src;
  // A path from the top of the disk keeps only the base's scheme and host.
  if (src.startsWith("/")) return pictureBase.replace(/^([a-z]+:\/\/[^/]*).*$/, "$1") + src;
  return pictureBase + src.replace(/^\.\//, "");
}

/** In a browser the page cannot read the folder the file is in until the person chooses it, so pictures named
    with a path come from here: `find` gives the address of one, `ask` has the person choose the folder. */
export type Pictures = {
  /** Whether a folder has been chosen. */
  chosen: boolean;
  find(path: string): Promise<string | undefined>;
  ask(): void;
};

let pictures: Pictures | undefined;
/** Counts the folders given, so a picture drawn from the last one is drawn again from this one. */
let picturesGiven = 0;
export function setPictures(next: Pictures | undefined) {
  pictures = next;
  picturesGiven += 1;
}

/** Sent to the editor after `setPictures`, to have the pictures in view drawn again. */
export const redrawPictures = StateEffect.define<null>();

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
  /** `width` and `height` are CSS lengths, or empty for the picture's own size. */
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly width = "",
    readonly height = "",
  ) {
    super();
  }
  /** The folder the picture was looked for in: a picture is looked for again once another is chosen. */
  readonly given = picturesGiven;
  eq(other: Picture) {
    return (
      other.src === this.src &&
      other.alt === this.alt &&
      other.width === this.width &&
      other.height === this.height &&
      other.given === this.given
    );
  }
  toDOM(view: EditorView) {
    const from = pictures;
    if (!from || isAddress(this.src)) return this.drawn(view, pictureAddress(this.src));
    // In a browser, a picture named with a path: its place is kept, and filled once it is known whether the
    // folder that was chosen has it.
    const path = this.src;
    const slot = document.createElement("span");
    slot.className = "doc-picture-slot";
    if (!from.chosen) {
      slot.append(this.waiting(view, from, path, false));
    } else {
      void from.find(path).then((address) => {
        slot.replaceChildren(address ? this.drawn(view, address) : this.waiting(view, from, path, true));
        view.requestMeasure();
      });
    }
    return slot;
  }
  drawn(view: EditorView, address: string): HTMLElement {
    const el = document.createElement("img");
    el.className = "doc-picture";
    el.alt = this.alt;
    el.src = address;
    // With a width, the height follows from the picture's shape, so it is never squeezed out of shape.
    if (this.width) el.style.width = this.width;
    else if (this.height) el.style.height = this.height;
    el.addEventListener("load", () => view.requestMeasure());
    // A press on the picture puts the cursor on it, which shows the markdown it was drawn from.
    el.addEventListener("mousedown", (event) => {
      event.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(el) } });
      view.focus();
    });
    return el;
  }
  /** What stands in for a picture the page cannot read yet: its path, and a button to choose the folder. */
  waiting(view: EditorView, from: Pictures, path: string, missing: boolean): HTMLElement {
    const el = document.createElement("span");
    el.className = "doc-picture-wait";
    const words = document.createElement("span");
    words.textContent = missing ? `${path} is not in that folder` : path;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "t-btn small";
    button.textContent = missing ? "Choose another folder…" : "Show pictures…";
    button.title = "Choose the folder this file is in, so doc can read its pictures";
    el.append(words, button);
    // A press on the button asks for the folder; one beside it puts the cursor here, as on a picture.
    el.addEventListener("mousedown", (event) => {
      event.preventDefault();
      if (event.target === button) return;
      view.dispatch({ selection: { anchor: view.posAtDOM(el) } });
      view.focus();
    });
    button.addEventListener("click", () => from.ask());
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

/** An `<img>` tag written in the markdown, and where it stands in the text it was found in. */
export type Tag = { from: number; to: number; src: string; alt: string; width: string; height: string };

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** A size as it is written in a tag (`300`, `300px`, `50%`), as a CSS length; empty if it is not one. */
function length(value: string): string {
  const found = /^\s*(\d+(?:\.\d+)?)\s*(px|%|em|rem|vw)?\s*$/i.exec(value);
  return found ? found[1] + (found[2] ?? "px").toLowerCase() : "";
}

/** Every `<img>` tag with a `src` in a piece of HTML. A size comes from `width` and `height`, or from `style`. */
export function pictureTags(html: string): Tag[] {
  const out: Tag[] = [];
  for (const tag of html.matchAll(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const given: Record<string, string> = {};
    for (const part of tag[0].slice(4).matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
      const value = (part[2] ?? part[3] ?? part[4] ?? "").replace(/&(amp|lt|gt|quot|apos);/g, (_all, name: string) => entities[name] ?? "");
      given[part[1]!.toLowerCase()] ??= value;
    }
    if (!given.src) continue;
    const styled = (name: string) => new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, "i").exec(given.style ?? "")?.[1] ?? "";
    out.push({
      from: tag.index,
      to: tag.index + tag[0].length,
      src: given.src,
      alt: given.alt ?? "",
      width: length(styled("width")) || length(given.width ?? ""),
      height: length(styled("height")) || length(given.height ?? ""),
    });
  }
  return out;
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

  /** HTML is shown as it is written, except its pictures: an `<img>` tag is drawn, at the size it asks for. */
  const html = (node: SyntaxNode) => {
    let at = node.from;
    for (const tag of pictureTags(doc.sliceString(node.from, node.to))) {
      const from = node.from + tag.from;
      const to = node.from + tag.to;
      const widget = new Picture(tag.src, tag.alt, tag.width, tag.height);
      // A tag broken over lines cannot be swapped for its picture, so it keeps its words too.
      if (touches(from, to) || doc.lineAt(from).number !== doc.lineAt(to).number) {
        out.push(Decoration.widget({ widget, side: 1 }).range(to));
        continue;
      }
      show(at, from);
      out.push(Decoration.replace({ widget }).range(from, to));
      at = to;
    }
    show(at, node.to);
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
            html(node);
            return false;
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
        update.transactions.some((tr) => tr.effects.some((effect) => effect.is(redrawPictures))) ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = build(update.view.state, update.view.visibleRanges, update.view.hasFocus);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
