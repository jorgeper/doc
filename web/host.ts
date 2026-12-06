/* The line to what is around the page. In the Mac app, messages go to its Swift side. In a browser there is
   no app and `inApp` is false: browser.ts does the app's part, and hears the same messages through `listen`. */

export type Settings = {
  theme: "system" | "light" | "dark";
  textSize: "small" | "medium" | "large";
  lineWidth: "narrow" | "medium" | "wide";
  autosave: boolean;
  spelling: boolean;
  wordCount: boolean;
};

export const defaults: Settings = {
  theme: "system",
  textSize: "medium",
  lineWidth: "medium",
  autosave: false,
  spelling: true,
  wordCount: false,
};

/** What the page tells the app. */
export type Message =
  | { type: "ready" }
  | { type: "change" }
  | { type: "open" }
  | { type: "new" }
  /** The banner's answers to a file that changed on disk: take the file's words, or keep the ones here. */
  | { type: "reload" }
  | { type: "keep" }
  | { type: "url"; href: string }
  | { type: "set"; key: keyof Settings; value: string | boolean }
  | { type: "makeDefault" };

type Handler = { postMessage(message: Message): void };
// (There is no window at all when the tests load this file.)
const handler =
  typeof window === "undefined"
    ? undefined
    : (window as unknown as { webkit?: { messageHandlers?: { doc?: Handler } } }).webkit?.messageHandlers?.doc;

export const inApp = handler !== undefined;

/** Who hears the messages in a browser, and the ones sent before anyone was listening. */
let listener: ((message: Message) => void) | undefined;
let unheard: Message[] = [];

export function listen(run: (message: Message) => void) {
  listener = run;
  for (const message of unheard.splice(0)) run(message);
}

export function post(message: Message) {
  if (handler) handler.postMessage(message);
  else if (listener) listener(message);
  else unheard.push(message);
}

/** Follows a link: the app opens it in the browser; a browser opens it in another tab. */
export function follow(href: string) {
  if (inApp) post({ type: "url", href });
  else window.open(href, "_blank", "noreferrer");
}

/** Where a browser keeps the settings, since there is no app to keep them. */
const key = "doc-settings";

export function savedSettings(): Settings {
  const given = (window as unknown as { docSettings?: Partial<Settings> }).docSettings;
  if (given) return { ...defaults, ...given };
  try {
    return { ...defaults, ...(JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<Settings>) };
  } catch {
    return { ...defaults };
  }
}

export function keepSettings(settings: Settings) {
  try {
    localStorage.setItem(key, JSON.stringify(settings));
  } catch {
    // A browser that keeps nothing still works; it only forgets.
  }
}

export function onSettingsKept(run: (settings: Settings) => void) {
  window.addEventListener("storage", (event) => {
    if (event.key === key) run(savedSettings());
  });
}
