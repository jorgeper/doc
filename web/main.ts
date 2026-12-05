/* The editor's page: one file at a time, or the "Nothing open" page when there is none. The Mac app drives it
   through `window.doc`, and hears from it through host.ts. */

import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from "@codemirror/commands";
import { deleteMarkupBackward, insertNewlineContinueMarkup, markdownLanguage } from "@codemirror/lang-markdown";
import { search, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorSelection, EditorState, Prec } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { follow, inApp, onSettingsKept, post, savedSettings, type Settings } from "./host.ts";
import { livePreview, setPictureBase } from "./live.ts";
import { type Notice, noticeWords } from "./notice.ts";
import sample from "./sample.md" with { type: "text" };
import { tablePreview } from "./table.ts";

const page = document.querySelector<HTMLElement>("#page")!;
const empty = document.querySelector<HTMLElement>("#empty")!;
const count = document.querySelector<HTMLElement>("#count")!;
const notice = document.querySelector<HTMLElement>("#notice")!;
const noticeText = document.querySelector<HTMLElement>("#notice-text")!;
const noticeReload = document.querySelector<HTMLButtonElement>("#notice-reload")!;
const noticeKeep = document.querySelector<HTMLButtonElement>("#notice-keep")!;

let settings = savedSettings();

/** Marks a change the app made (loading a file), so the app is not told its own file was edited. */
const fromApp = Annotation.define<boolean>();
const spelling = new Compartment();

/** Puts the same characters on both sides of what is selected, or takes them away if they are there. */
const wrap = (chars: string) => (view: EditorView) => {
  const n = chars.length;
  view.dispatch(
    view.state.changeByRange((range) => {
      const before = view.state.sliceDoc(range.from - n, range.from);
      const after = view.state.sliceDoc(range.to, range.to + n);
      if (before === chars && after === chars) {
        return {
          changes: [
            { from: range.from - n, to: range.from },
            { from: range.to, to: range.to + n },
          ],
          range: EditorSelection.range(range.from - n, range.to - n),
        };
      }
      return {
        changes: [
          { from: range.from, insert: chars },
          { from: range.to, insert: chars },
        ],
        range: EditorSelection.range(range.from + n, range.to + n),
      };
    }),
  );
  return true;
};

/** What the banner is saying about the file on disk, if anything. */
let noticed: Notice | undefined;
function drawNotice() {
  notice.hidden = noticed === undefined;
  if (!noticed) return;
  const words = noticeWords(noticed);
  noticeText.textContent = words.text;
  noticeReload.hidden = words.reload === undefined;
  noticeReload.textContent = words.reload ?? "";
  noticeKeep.textContent = words.keep;
}

let countTimer: ReturnType<typeof setTimeout> | undefined;
function drawCount() {
  if (!settings.wordCount || !empty.hidden) {
    count.hidden = true;
    return;
  }
  const words = view.state.doc.toString().match(/\S+/g)?.length ?? 0;
  count.textContent = `${words.toLocaleString()} ${words === 1 ? "word" : "words"}`;
  count.hidden = false;
}

function fresh(text: string): EditorState {
  return EditorState.create({
    doc: text,
    extensions: [
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      markdownLanguage,
      livePreview,
      tablePreview,
      search({ top: true }),
      spelling.of(EditorView.contentAttributes.of({ spellcheck: String(settings.spelling) })),
      Prec.high(
        keymap.of([
          { key: "Enter", run: insertNewlineContinueMarkup },
          { key: "Backspace", run: deleteMarkupBackward },
          { key: "Mod-b", run: wrap("**") },
          { key: "Mod-i", run: wrap("*") },
        ]),
      ),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        if (!update.transactions.every((tr) => tr.annotation(fromApp))) {
          post({ type: "change" });
          // Typing under the banner: from now on, reloading would lose something.
          if (noticed?.kind === "changed" && !noticed.unsaved) {
            noticed = { kind: "changed", unsaved: true };
            drawNotice();
          }
        }
        clearTimeout(countTimer);
        countTimer = setTimeout(drawCount, 200);
      }),
      EditorView.domEventHandlers({
        // ⌘-click follows a link; a plain click puts the cursor in it, to edit it.
        mousedown(event) {
          if (!event.metaKey && !event.ctrlKey) return false;
          const href = (event.target as Element).closest<HTMLElement>("[data-href]")?.dataset.href;
          if (!href) return false;
          event.preventDefault();
          follow(href);
          return true;
        },
      }),
    ],
  });
}

const view = new EditorView({ state: fresh(""), parent: page });

function apply(next: Settings) {
  settings = next;
  const root = document.documentElement;
  if (next.theme === "system") delete root.dataset.theme;
  else root.dataset.theme = next.theme;
  root.dataset.size = next.textSize;
  root.dataset.width = next.lineWidth;
  view.dispatch({ effects: spelling.reconfigure(EditorView.contentAttributes.of({ spellcheck: String(next.spelling) })) });
  drawCount();
}

/** Shows a file's text, from its first line, with nothing to undo. */
function open(text: string, pictures = "") {
  clearNotice();
  setPictureBase(pictures);
  view.setState(fresh(text));
  empty.hidden = true;
  page.hidden = false;
  view.scrollDOM.scrollTop = 0;
  view.focus();
  drawCount();
}

/** Takes in a file that changed on disk while open, keeping the cursor near where it was. */
function reload(text: string) {
  if (text === view.state.doc.toString()) return;
  const at = Math.min(view.state.selection.main.head, text.length);
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    selection: { anchor: at },
    annotations: fromApp.of(true),
  });
}

/** Says that the file holds `text` now, which the app did not write. Answers false, and says nothing, when
    those are the very words here. */
function changedOnDisk(text: string, unsaved: boolean): boolean {
  if (text === view.state.doc.toString()) {
    clearNotice();
    return false;
  }
  noticed = { kind: "changed", unsaved };
  drawNotice();
  return true;
}

/** Says that the file is no longer where it was. */
function goneFromDisk() {
  noticed = { kind: "gone" };
  drawNotice();
}

function clearNotice() {
  noticed = undefined;
  drawNotice();
}

noticeReload.addEventListener("click", () => {
  // The app reads the file and takes the banner down once it has.
  post({ type: "reload" });
  view.focus();
});
noticeKeep.addEventListener("click", () => {
  clearNotice();
  post({ type: "keep" });
  view.focus();
});

function close() {
  clearNotice();
  view.setState(fresh(""));
  page.hidden = true;
  empty.hidden = false;
  drawCount();
}

/** A file is being dragged over the window, or no longer is: Doc's face on the "Nothing open" page says so. */
function dragging(over: boolean) {
  empty.classList.toggle("over", over);
}

const api = {
  open,
  dragging,
  reload,
  changedOnDisk,
  goneFromDisk,
  clearNotice,
  close,
  apply,
  text: () => view.state.doc.toString(),
  undo: () => undo(view),
  redo: () => redo(view),
  find: () => searchKeymap.find((k) => k.key === "Mod-f")?.run?.(view),
  focus: () => view.focus(),
};
export type Doc = typeof api;
(window as unknown as { doc: Doc }).doc = api;

/** Starts an empty file from the "Nothing open" page. */
function start() {
  open("");
  post({ type: "new" });
}

document.querySelector("#new")!.addEventListener("click", start);
document.querySelector("#open")!.addEventListener("click", () => {
  if (inApp) post({ type: "open" });
  else pick();
});

// Typing on the "Nothing open" page starts a new file with what was typed.
document.addEventListener("keydown", (event) => {
  if (empty.hidden || event.metaKey || event.ctrlKey || event.altKey || event.key.length !== 1) return;
  start();
});

apply(settings);
close();

// In a browser, with no app around the page: files come from a file chooser or a drop, and the settings
// page (⌘, opens it in another tab) keeps what is chosen in the browser.
function pick() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".md,.markdown,.txt,text/markdown,text/plain";
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (file) open(await file.text());
  });
  input.click();
}

if (!inApp) {
  onSettingsKept(apply);
  document.addEventListener("dragover", (event) => event.preventDefault());
  // A drag enters and leaves every element it crosses, so the ones it is inside are counted.
  let inside = 0;
  document.addEventListener("dragenter", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    inside += 1;
    dragging(true);
  });
  document.addEventListener("dragleave", () => {
    inside = Math.max(0, inside - 1);
    if (inside === 0) dragging(false);
  });
  document.addEventListener("drop", async (event) => {
    event.preventDefault();
    inside = 0;
    dragging(false);
    const file = event.dataTransfer?.files[0];
    if (file) open(await file.text());
  });
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === ",") {
      event.preventDefault();
      window.open("./settings.html", "_blank");
    }
  });
  // Add ?sample to the address to start with a file that has a little of everything in it.
  if (new URLSearchParams(location.search).has("sample")) open(sample);
}

post({ type: "ready" });
