/* What the Mac app does around the editor's page, done by the page itself when it is opened in a browser:
   opening and saving the one file, the menu and its shortcuts, the tab's title, asking before changes are
   lost, noticing the file change on disk, the settings, and the folder pictures are read from.

   Chrome and Edge let a page write to the file it opened. Safari and Firefox do not, so there "saving" is
   downloading the file, and nothing is known of what happens to the one on disk. */

import { applyTheme, askText, icon, type IconName, toast } from "tofu";
import { keepSettings, listen, type Message, onSettingsKept, savedSettings, type Settings } from "./host.ts";
import type { Doc } from "./main.ts";
import { baseOf, type Listed, pathIn } from "./pictures.ts";
import sample from "./sample.md" with { type: "text" };

// ---------- What the browser can do ----------

type Access = "granted" | "denied" | "prompt";
type FileHandle = FileSystemFileHandle & {
  queryPermission?(options: { mode: "readwrite" }): Promise<Access>;
  requestPermission?(options: { mode: "readwrite" }): Promise<Access>;
};
type Pickers = {
  showOpenFilePicker?(options?: object): Promise<FileHandle[]>;
  showSaveFilePicker?(options?: object): Promise<FileHandle>;
  showDirectoryPicker?(options?: object): Promise<FileSystemDirectoryHandle>;
};
const pickers = window as unknown as Pickers;

/** Whether this browser lets the page write to a file on disk. */
const writes = typeof pickers.showOpenFilePicker === "function" && typeof pickers.showSaveFilePicker === "function";

const kinds = [{ description: "Markdown", accept: { "text/markdown": [".md", ".markdown"], "text/plain": [".txt"] } }];

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
/** An iPhone or iPad, whose Safari asks for a file through the Files app. An iPad's Safari says it is a Mac,
    but a Mac has no touch screen. */
const ios = /iPhone|iPad|iPod/.test(navigator.platform) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

/** Asks for files with the browser's own file input, for a browser without the newer pickers. The input is put
    in the page while it is open: Safari on an iPhone drops the chosen file of an input that is not. */
function pickWith(setup: (input: HTMLInputElement) => void, chosen: (files: FileList) => void) {
  const input = document.createElement("input");
  input.type = "file";
  input.hidden = true;
  setup(input);
  const done = () => input.remove();
  input.addEventListener("change", () => {
    done();
    if (input.files && input.files.length > 0) chosen(input.files);
  });
  input.addEventListener("cancel", done);
  document.body.append(input);
  input.click();
}

/** A shortcut as this computer writes it: ⇧⌘S on a Mac, Ctrl+Shift+S elsewhere. */
function keys(letter: string, shift = false): string {
  return mac ? `${shift ? "⇧" : ""}⌘${letter}` : `Ctrl+${shift ? "Shift+" : ""}${letter}`;
}

function named(error: unknown, name: string): boolean {
  return error instanceof Error && error.name === name;
}

/** Says that something could not be done. Backing out of a browser's own panel is not a failure. */
function failed(doing: string, error: unknown) {
  if (named(error, "AbortError")) return;
  toast(`Could not ${doing}${error instanceof Error && error.message ? `: ${error.message}` : "."}`, { tone: "bad", ms: 6000 });
}

// ---------- The one file ----------

type Open = {
  name: string;
  /** The file on disk, where the browser lets the page keep hold of it. */
  handle?: FileHandle;
  /** The file as it was when it was read: how it is found again in a folder chosen for its pictures. */
  read?: File;
};

let doc: Doc;
let settings = savedSettings();
/** The file that is open, or nothing for one not saved yet (or when nothing is open). */
let file: Open | undefined;
/** Whether a file, saved or not, is showing; false on the "Nothing open" page. */
let isOpen = false;
let edited = false;
/** What the file held when it was last read or written here, to tell this page's saves from changes made
    elsewhere. */
let onDisk: string | undefined;
/** The file's date and size when it was last looked at, or "gone". */
let seen: string | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** A save is under way, or a question about one is on the screen. */
let busy = false;
/** The file the person has been asked for leave to write to, for saving automatically: asked once. */
let askedToWrite: FileHandle | undefined;

function stamp(read: File): string {
  return `${read.lastModified}:${read.size}`;
}

function drawTitle() {
  document.title = isOpen ? `${edited ? "• " : ""}${file?.name ?? "Untitled"}` : "doc";
}

function setEdited(now: boolean) {
  edited = now;
  drawTitle();
}

/** Notes which file is showing: its name in the tab's title, and how it looked on disk. */
function show(next: Open | undefined) {
  file = next;
  isOpen = true;
  seen = next?.read ? stamp(next.read) : undefined;
  askedToWrite = undefined;
  setEdited(false);
}

/** Opens a file in place of the one that is open, once that one's changes are saved or let go. */
async function open(read: File, handle?: FileHandle) {
  if (!(await settle())) return;
  let text: string;
  try {
    text = await read.text();
  } catch (error) {
    failed(`open ${read.name}`, error);
    return;
  }
  onDisk = text;
  show({ name: read.name, handle, read });
  await keepFolder();
  doc.open(text);
}

async function chooseFile() {
  if (pickers.showOpenFilePicker) {
    try {
      const [handle] = await pickers.showOpenFilePicker({ types: kinds });
      if (handle) await open(await handle.getFile(), handle);
    } catch (error) {
      failed("open the file", error);
    }
    return;
  }
  pickWith(
    (input) => {
      // The Files app on an iPhone does not know markdown by these names and greys out every .md file, so
      // there the kind of file is checked once it is chosen.
      if (!ios) input.accept = ".md,.markdown,.txt,text/markdown,text/plain";
    },
    (files) => {
      const read = files[0];
      if (!read) return;
      if (ios && !/\.(md|markdown|txt)$/i.test(read.name)) {
        toast(`doc opens markdown and text files, and ${read.name} is neither.`, { tone: "bad", ms: 6000 });
        return;
      }
      void open(read);
    },
  );
}

async function newFile() {
  if (!(await settle())) return;
  onDisk = undefined;
  show(undefined);
  showFolder(undefined);
  doc.open("");
}

/** Closes the file and goes back to the "Nothing open" page. */
async function closeFile() {
  if (!isOpen || !(await settle())) return;
  file = undefined;
  isOpen = false;
  onDisk = undefined;
  seen = undefined;
  setEdited(false);
  showFolder(undefined);
  doc.close();
}

// ---------- Questions ----------

type Choice<T> = { label: string; value: T; kind?: "primary" | "danger" };

/** Asks a question with a button for each answer, in a tofu dialog. Escape is `otherwise`. */
function choose<T>(title: string, body: string, choices: Choice<T>[], otherwise: T): Promise<T> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "t-dialog";
    const head = document.createElement("h2");
    head.className = "t-dialog-title";
    head.textContent = title;
    const words = document.createElement("p");
    words.className = "t-dialog-body";
    words.textContent = body;
    const acts = document.createElement("div");
    acts.className = "t-dialog-acts";
    let answer = otherwise;
    let first: HTMLButtonElement | undefined;
    for (const choice of choices) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `t-btn${choice.kind ? ` ${choice.kind}` : ""}`;
      button.textContent = choice.label;
      button.addEventListener("click", () => {
        answer = choice.value;
        dialog.close();
      });
      if (choice.kind === "primary") first = button;
      acts.append(button);
    }
    dialog.append(head, words, acts);
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(answer);
    });
    document.body.append(dialog);
    dialog.showModal();
    first?.focus();
  });
}

/** Whether a question is on the screen: shortcuts wait until it is answered. */
function asking(): boolean {
  return document.querySelector("dialog[open]") !== null;
}

/** Resolves true once the open file has no unsaved changes: at once if it has none, and otherwise after they
    are saved or the person lets them go. False if the person backs out. */
async function settle(): Promise<boolean> {
  clearTimeout(saveTimer);
  if (!edited) return true;
  if (file?.handle && settings.autosave) return save();
  const answer = await choose(
    `Do you want to save the changes to ${file?.name ?? "this new file"}?`,
    "Your changes will be lost if you don't save them.",
    [
      { label: "Don't Save", value: "discard" },
      { label: "Cancel", value: "cancel" },
      { label: "Save", value: "save", kind: "primary" },
    ],
    "cancel",
  );
  if (answer === "save") return save();
  if (answer === "cancel") return false;
  setEdited(false);
  return true;
}

// ---------- Saving ----------

function scheduleSave() {
  clearTimeout(saveTimer);
  if (!settings.autosave || !file?.handle) return;
  saveTimer = setTimeout(() => void save({ quiet: true }), 1000);
}

/** Writes the file, first asking where if it has never been saved (or if `asking` is true: Save As).
    Changes made to the file elsewhere are never written over without a word: the person is asked first, or,
    when the save is one nobody asked for (`quiet`: saving automatically), nothing is written and the banner
    says why. Resolves true when the words on the screen are saved. */
async function save(options: { asking?: boolean; quiet?: boolean } = {}): Promise<boolean> {
  clearTimeout(saveTimer);
  if (!isOpen) return true;
  if (busy) return false;
  busy = true;
  try {
    return await (writes ? write(options) : download(options));
  } finally {
    busy = false;
  }
}

async function write({ asking = false, quiet = false }): Promise<boolean> {
  const text = doc.text();
  let handle = file?.handle;
  let chosen = false;
  if (!handle || asking) {
    if (quiet) return false;
    try {
      handle = await pickers.showSaveFilePicker!({ suggestedName: file?.name ?? "Untitled.md", types: kinds });
    } catch (error) {
      failed("save the file", error);
      return false;
    }
    chosen = true;
  }
  // A place just chosen in the browser's panel has been asked about there.
  if (!chosen) {
    if (quiet && !(await mayWrite(handle))) return false;
    if (await changedElsewhere(handle, text)) {
      if (quiet) {
        await lookAtDisk();
        return false;
      }
      const answer = await choose(
        `“${handle.name}” has changed on disk since doc last read it.`,
        "Saving here would replace those changes with yours. You can save yours as another file, or cancel and reload the file from the banner.",
        [
          { label: "Replace", value: "replace", kind: "danger" },
          { label: "Cancel", value: "cancel" },
          { label: "Save As…", value: "saveAs", kind: "primary" },
        ],
        "cancel",
      );
      if (answer === "saveAs") return write({ asking: true });
      if (answer === "cancel") {
        await lookAtDisk();
        return false;
      }
    }
  }
  let read: File;
  try {
    // The browser writes to a copy that takes the file's place when it is closed, so a failure part way
    // through leaves the old file whole.
    const out = await handle.createWritable();
    await out.write(text);
    await out.close();
    read = await handle.getFile();
  } catch (error) {
    if (quiet) return false;
    // A file that was moved or deleted cannot be written to: the person says where it goes now.
    if (named(error, "NotFoundError") && !chosen) return write({ asking: true });
    // The browser asked whether doc may change the file, and the answer was no.
    if (named(error, "NotAllowedError")) toast("Not saved: the browser was not allowed to change the file.", { tone: "bad", ms: 6000 });
    else failed(`save ${handle.name}`, error);
    return false;
  }
  onDisk = text;
  doc.clearNotice();
  if (chosen) {
    show({ name: handle.name, handle, read });
    await keepFolder();
  } else {
    seen = stamp(read);
  }
  return saved(text);
}

/** Saving, where the page cannot write to a file: the browser downloads the words as a file. */
async function download({ asking = false, quiet = false }): Promise<boolean> {
  if (quiet) return false;
  const text = doc.text();
  let name = file?.name;
  if (!name || asking) {
    const typed = await askText({ title: "Save as", value: name ?? "Untitled.md", ok: "Save", label: "The file's name", required: true });
    if (typed === null || typed.trim() === "") return false;
    name = /\.[a-z0-9]+$/i.test(typed.trim()) ? typed.trim() : `${typed.trim()}.md`;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  onDisk = text;
  if (name !== file?.name) file = { ...file, name };
  // The first time, say why the file went to the downloads folder and not back where it came from.
  let told = false;
  try {
    told = localStorage.getItem("doc-told-download") === "yes";
    localStorage.setItem("doc-told-download", "yes");
  } catch {
    // A browser that keeps nothing is told each time.
  }
  if (told) toast(`Downloaded ${name}`);
  else toast(`Downloaded ${name}. This browser cannot save over the file you opened, so doc downloads a copy each time you save.`, { ms: 9000 });
  return saved(text);
}

/** The words `text` are saved. Whether the ones on the screen are too: something may have been typed since. */
function saved(text: string): boolean {
  const since = doc.text() !== text;
  setEdited(since);
  if (since) scheduleSave();
  return !since;
}

/** Whether a save nobody asked for may write to the file. The browser asks the person once for each file,
    and only while they are using the page: it will not ask at any other moment. */
async function mayWrite(handle: FileHandle): Promise<boolean> {
  if (!handle.queryPermission || !handle.requestPermission) return true;
  const access = await handle.queryPermission({ mode: "readwrite" });
  if (access === "granted") return true;
  if (access === "denied" || askedToWrite === handle || !navigator.userActivation?.isActive) return false;
  askedToWrite = handle;
  try {
    return (await handle.requestPermission({ mode: "readwrite" })) === "granted";
  } catch {
    return false;
  }
}

// ---------- Changes made elsewhere ----------

/** Whether the file holds something other than what was last read or written here, and other than what is
    about to be written. A file that is gone has nothing in it to lose. */
async function changedElsewhere(handle: FileHandle, writing: string): Promise<boolean> {
  if (onDisk === undefined) return false;
  try {
    const now = await (await handle.getFile()).text();
    return now !== onDisk && now !== writing;
  } catch {
    return false;
  }
}

/** Compares the file with what was last read or written here, and puts up the banner when they differ (or
    when the file is gone), and takes it down when they do not. Nothing in the editor is changed: the person
    answers the banner. */
async function lookAtDisk() {
  const handle = file?.handle;
  if (!handle) return;
  let read: File;
  let text: string;
  try {
    read = await handle.getFile();
    text = await read.text();
  } catch (error) {
    if (named(error, "NotFoundError") && file?.handle === handle) {
      seen = "gone";
      doc.goneFromDisk();
    }
    return;
  }
  if (file?.handle !== handle) return;
  seen = stamp(read);
  if (text === onDisk) {
    doc.clearNotice();
    return;
  }
  // The file holds the very words in the editor: there is nothing to tell, and nothing to save.
  if (!doc.changedOnDisk(text, edited)) {
    clearTimeout(saveTimer);
    onDisk = text;
    setEdited(false);
  }
}

/** A browser does not tell a page when a file changes, so the page looks: now and then while it is in view,
    and when the person comes back to it. Only the file's date and size are read unless they have changed. */
async function glance() {
  const handle = file?.handle;
  if (!handle || busy) return;
  let now: string;
  try {
    now = stamp(await handle.getFile());
  } catch (error) {
    if (!named(error, "NotFoundError")) return;
    now = "gone";
  }
  if (now !== seen && file?.handle === handle) await lookAtDisk();
}

/** The banner's "Reload": the file's words take the place of the ones in the editor. */
async function reloadFromDisk() {
  const handle = file?.handle;
  if (!handle) return;
  try {
    const read = await handle.getFile();
    const text = await read.text();
    clearTimeout(saveTimer);
    onDisk = text;
    seen = stamp(read);
    setEdited(false);
    doc.reload(text);
    doc.clearNotice();
  } catch (error) {
    failed(`read ${handle.name}`, error);
    await lookAtDisk();
  }
}

/** The banner's "Keep mine": the words in the editor stay, and the next save puts them in the file in place of
    what is there now, which the person has been told about. */
async function keepMine() {
  const handle = file?.handle;
  if (!handle) return;
  try {
    const read = await handle.getFile();
    onDisk = await read.text();
    seen = stamp(read);
  } catch {
    // The file is gone: there is nothing there to keep or to lose.
    return;
  }
  setEdited(true);
  scheduleSave();
}

// ---------- Pictures ----------

/** The folder the person chose for pictures named with a path, and where the open file is in it. A browser
    that hands over a folder to walk gives `dir`; one that only lists a folder's files gives `files`. */
type Folder = {
  dir?: FileSystemDirectoryHandle;
  files?: Map<string, File>;
  listing?: Listed[];
  base: string[];
};

let folder: Folder | undefined;
/** Takes back the addresses made for the last folder's pictures. */
let forget = () => {};

function showFolder(next: Folder | undefined) {
  forget();
  folder = next;
  const made = new Map<string, Promise<string | undefined>>();
  let live = true;
  forget = () => {
    live = false;
    for (const address of made.values()) void address.then((made) => made && URL.revokeObjectURL(made));
  };
  doc.pictures({
    chosen: next !== undefined,
    ask: () => void chooseFolder(),
    find(path) {
      const parts = next && live ? pathIn(next.base, path) : undefined;
      if (!next || !parts) return Promise.resolve(undefined);
      const at = parts.join("/");
      let address = made.get(at);
      if (!address) {
        address = pictureIn(next, parts).then((picture) => (picture ? URL.createObjectURL(picture) : undefined));
        made.set(at, address);
      }
      return address;
    },
  });
}

async function pictureIn(from: Folder, parts: string[]): Promise<File | undefined> {
  if (from.files) return from.files.get(parts.join("/"));
  if (!from.dir) return undefined;
  try {
    let dir = from.dir;
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    return await (await dir.getFileHandle(parts[parts.length - 1]!)).getFile();
  } catch {
    return undefined;
  }
}

/** Where the open file is in a folder the browser handed over; at the top when it is not in it. */
async function baseIn(dir: FileSystemDirectoryHandle, handle: FileHandle | undefined): Promise<string[] | undefined> {
  if (!handle) return undefined;
  try {
    return (await dir.resolve(handle))?.slice(0, -1);
  } catch {
    return undefined;
  }
}

/** Has the person choose the folder the file is in, so that its pictures can be read. */
async function chooseFolder() {
  if (pickers.showDirectoryPicker) {
    try {
      const dir = await pickers.showDirectoryPicker({ id: "doc-pictures", ...(file?.handle ? { startIn: file.handle } : {}) });
      showFolder({ dir, base: (await baseIn(dir, file?.handle)) ?? [] });
    } catch (error) {
      failed("read the folder", error);
    }
    return;
  }
  pickWith(
    (input) => {
      input.webkitdirectory = true;
    },
    (chosen) => {
      const files = new Map<string, File>();
      const listing: Listed[] = [];
      for (const each of chosen) {
        // A file's path starts with the name of the folder that was chosen.
        const path = each.webkitRelativePath.split("/").slice(1);
        files.set(path.join("/"), each);
        listing.push({ path, size: each.size, lastModified: each.lastModified });
      }
      if (listing.length > 0) showFolder({ files, listing, base: baseOf(listing, file?.read) ?? [] });
    },
  );
}

/** Another file is open now. The folder is kept when that file is in it too, and let go otherwise. */
async function keepFolder() {
  if (!folder) return;
  const base = folder.dir ? await baseIn(folder.dir, file?.handle) : folder.listing ? baseOf(folder.listing, file?.read) : undefined;
  showFolder(base ? { ...folder, base } : undefined);
}

// ---------- The menu, its shortcuts, and the settings ----------

type Item = { label: string; icon: IconName; keys?: string; run: () => unknown; needsFile?: boolean };

function makeMenu() {
  const items: (Item | "-")[] = [
    { label: "New", icon: "file", run: newFile },
    { label: "Open…", icon: "folder", keys: keys("O"), run: chooseFile },
    "-",
    { label: "Save", icon: "download", keys: keys("S"), run: () => save(), needsFile: true },
    { label: "Save As…", icon: "copy", keys: keys("S", true), run: () => save({ asking: true }), needsFile: true },
    { label: "Close", icon: "close", run: closeFile, needsFile: true },
    "-",
    { label: "Find…", icon: "search", keys: keys("F"), run: () => doc.find(), needsFile: true },
    "-",
    { label: "Settings…", icon: "settings", keys: keys(","), run: showSettings },
  ];

  const menu = document.createElement("div");
  menu.id = "menu";
  menu.className = "t-menu";
  menu.popover = "auto";
  menu.setAttribute("role", "menu");
  const needFile: HTMLButtonElement[] = [];
  for (const item of items) {
    if (item === "-") {
      const line = document.createElement("div");
      line.className = "t-menu-sep";
      menu.append(line);
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "t-menu-item";
    button.setAttribute("role", "menuitem");
    const label = document.createElement("span");
    label.textContent = item.label;
    button.append(icon(item.icon, 16), label);
    if (item.keys) {
      const hint = document.createElement("span");
      hint.className = "menu-keys";
      hint.textContent = item.keys;
      button.append(hint);
    }
    button.addEventListener("click", () => void item.run());
    if (item.needsFile) needFile.push(button);
    menu.append(button);
  }
  // What needs a file is dimmed on the "Nothing open" page.
  menu.addEventListener("beforetoggle", () => {
    for (const button of needFile) button.disabled = !isOpen;
  });

  const opener = document.createElement("button");
  opener.type = "button";
  opener.id = "menu-button";
  opener.className = "t-btn icon quiet";
  opener.setAttribute("aria-label", "Menu");
  opener.title = "Menu";
  opener.setAttribute("popovertarget", "menu");
  opener.append(icon("more", 18));
  document.body.append(opener, menu);
}

let settingsDialog: HTMLDialogElement | undefined;

function applySettings(next: Settings) {
  settings = next;
  doc.apply(next);
  applyTheme(next.theme);
  if (edited) scheduleSave();
}

/** The settings: the same page the Mac app shows in a window of its own, here in a dialog over the editor. */
function showSettings() {
  if (settingsDialog) return;
  const dialog = document.createElement("dialog");
  dialog.className = "t-dialog doc-settings";
  const head = document.createElement("header");
  const title = document.createElement("h2");
  title.className = "t-dialog-title";
  title.textContent = "Settings";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "t-btn icon quiet small";
  close.setAttribute("aria-label", "Close");
  close.append(icon("close", 16));
  close.addEventListener("click", () => dialog.close());
  head.append(title, close);
  const frame = document.createElement("iframe");
  frame.title = "Settings";
  const embedded = (window as Window & { docSettingsPage?: string }).docSettingsPage;
  if (embedded) {
    frame.srcdoc = embedded.replace(
      "<head>",
      `<head><script>window.docSettings=${JSON.stringify(settings).replaceAll("<", "\\u003c")};</script>`,
    );
  } else frame.src = "./settings.html";
  // The dialog is as tall as the page in it, up to what the window has room for.
  frame.addEventListener("load", () => {
    // `bun run dev` serves the page without the ending of its name.
    if (!embedded && !frame.contentDocument?.querySelector(".settings") && frame.getAttribute("src") !== "./settings") {
      frame.src = "./settings";
      return;
    }
    const height = frame.contentDocument?.documentElement.scrollHeight;
    if (height) frame.style.height = `${height}px`;
  });
  dialog.append(head, frame);
  // A press on the dimmed page around it closes it.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    settingsDialog = undefined;
    if (isOpen) doc.focus();
  });
  settingsDialog = dialog;
  document.body.append(dialog);
  dialog.showModal();
}

function hear(message: Message) {
  switch (message.type) {
    case "change":
      setEdited(true);
      scheduleSave();
      break;
    case "new":
      // The page has already started an empty file, from its "Nothing open" page.
      onDisk = undefined;
      show(undefined);
      break;
    case "open":
      void chooseFile();
      break;
    case "reload":
      void reloadFromDisk();
      break;
    case "keep":
      void keepMine();
      break;
  }
}

export function start(page: Doc) {
  doc = page;
  document.documentElement.classList.add("web");
  // Tofu keeps the browser's own colour (the tab strip, a phone's status bar) the same as the page's.
  applyTheme(settings.theme);
  onSettingsKept(applySettings);

  makeMenu();
  showFolder(undefined);
  listen(hear);

  // ⌘N and ⌘W belong to the browser, which does not let a page have them: those two are in the menu only.
  const hint = document.querySelector(".empty-keys");
  if (hint) {
    const key = document.createElement("kbd");
    key.textContent = keys("O");
    hint.replaceChildren(key, " opens a file");
  }

  window.addEventListener(
    "keydown",
    (event) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== "s" && key !== "o" && key !== ",") return;
      if (key !== "s" && event.shiftKey) return;
      // The browser's own "save this page" and "open a file" are never what is meant here.
      event.preventDefault();
      event.stopPropagation();
      if (asking()) return;
      if (key === "s") void save({ asking: event.shiftKey });
      else if (key === "o") void chooseFile();
      else showSettings();
    },
    true,
  );

  // Escape in the settings is pressed inside their own page, which passes it on.
  window.addEventListener("message", (event: MessageEvent<string | { type: "doc-settings"; settings: Settings }>) => {
    const frame = settingsDialog?.querySelector("iframe");
    const origin = location.protocol === "file:" ? "null" : location.origin;
    if (!frame || event.source !== frame.contentWindow || event.origin !== origin) return;
    if (event.data === "doc-close-settings") settingsDialog?.close();
    if (typeof event.data === "object" && event.data?.type === "doc-settings") {
      keepSettings(event.data.settings);
      applySettings(event.data.settings);
    }
  });

  // Leaving the page with changes that are not saved: the browser asks, in its own words.
  window.addEventListener("beforeunload", (event) => {
    if (edited) event.preventDefault();
  });

  setInterval(() => {
    if (document.visibilityState === "visible") void glance();
  }, 2000);
  window.addEventListener("focus", () => void glance());

  // A file dropped on the page is opened. A drag enters and leaves every element it crosses, so the ones it
  // is inside are counted.
  let inside = 0;
  document.addEventListener("dragover", (event) => event.preventDefault());
  document.addEventListener("dragenter", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    inside += 1;
    doc.dragging(true);
  });
  document.addEventListener("dragleave", () => {
    inside = Math.max(0, inside - 1);
    if (inside === 0) doc.dragging(false);
  });
  document.addEventListener("drop", (event) => {
    event.preventDefault();
    inside = 0;
    doc.dragging(false);
    const read = event.dataTransfer?.files[0];
    // The file itself, to save back to, has to be asked for before the drop is over.
    const item = event.dataTransfer?.items[0] as (DataTransferItem & { getAsFileSystemHandle?(): Promise<FileSystemHandle | null> }) | undefined;
    const held = writes ? item?.getAsFileSystemHandle?.() : undefined;
    void (async () => {
      const handle = await held?.catch(() => null);
      if (handle?.kind === "file") await open(await (handle as FileHandle).getFile(), handle as FileHandle);
      else if (read && handle?.kind !== "directory") await open(read);
    })().catch((error) => failed("open the file", error));
  });

  // Add ?sample to the address to start with a file that has a little of everything in it.
  if (new URLSearchParams(location.search).has("sample")) {
    onDisk = undefined;
    show(undefined);
    doc.open(sample);
  }
  drawTitle();
}
