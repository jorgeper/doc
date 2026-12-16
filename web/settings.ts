/* The settings window's page. Each control shows one setting and tells the app when it is changed; the app
   keeps the settings and passes them on to the editor. In a browser they are kept in the browser instead, and
   the page is shown in a dialog over the editor. */

import { inApp, keepSettings, post, savedSettings, type Settings } from "./host.ts";

const settings = savedSettings();

function draw() {
  const root = document.documentElement;
  if (settings.theme === "system") delete root.dataset.theme;
  else root.dataset.theme = settings.theme;
  for (const seg of document.querySelectorAll<HTMLElement>(".t-seg[data-key]")) {
    const value = settings[seg.dataset.key as keyof Settings];
    for (const button of seg.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.value === value));
  }
  for (const box of document.querySelectorAll<HTMLInputElement>("input[data-key]")) {
    box.checked = settings[box.dataset.key as keyof Settings] === true;
  }
}

function set(key: keyof Settings, value: string | boolean) {
  (settings as Record<string, string | boolean>)[key] = value;
  draw();
  if (inApp) post({ type: "set", key, value });
  else {
    keepSettings(settings);
    if (window.parent !== window) {
      window.parent.postMessage({ type: "doc-settings", settings }, location.origin === "null" ? "*" : location.origin);
    }
  }
}

for (const seg of document.querySelectorAll<HTMLElement>(".t-seg[data-key]")) {
  seg.addEventListener("click", (event) => {
    const value = (event.target as Element).closest<HTMLElement>("button")?.dataset.value;
    if (value) set(seg.dataset.key as keyof Settings, value);
  });
}

for (const box of document.querySelectorAll<HTMLInputElement>("input[data-key]")) {
  box.addEventListener("change", () => set(box.dataset.key as keyof Settings, box.checked));
}

document.querySelector("#default")!.addEventListener("click", () => post({ type: "makeDefault" }));

if (!inApp) {
  // What only the app can do is not offered: making doc the app that opens markdown files, and, in a browser
  // that cannot write to a file, saving by itself.
  document.querySelector<HTMLElement>("#files")!.hidden = true;
  if (!("showSaveFilePicker" in window)) document.querySelector<HTMLElement>("#autosave")!.hidden = true;
  // Escape closes the dialog the page is in, which cannot see a key pressed here.
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && window.parent !== window) {
      window.parent.postMessage("doc-close-settings", location.origin === "null" ? "*" : location.origin);
    }
  });
}

draw();
post({ type: "ready" });
