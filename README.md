# doc

A small, fast markdown editor for the Mac. One window, one file at a time. The file is shown as it reads,
and the markdown behind any piece of it (a heading's `##`, a link's address) appears when the cursor is on
it, so it is edited in place.

It is a thin Swift app around one web page: [CodeMirror 6](https://codemirror.net) for the editing, and
[tofu](https://github.com/jorgeper/tofu) for the look. The same page works on its own in a browser, with
nothing to install.

## Edit a table

Click a cell and type. Bold, italic, code and links stay visible as you edit. Changing a link's words
keeps its address. The file on disk is still ordinary markdown.

- The bar above the table adds a column on either side of the selected cell or removes its column.
- The bar beside the table adds a row above or below the cell or removes its row. Hover over a button to
  see what will change. The header and the last column always stay.
- Turn on **Raw** above the table to see and edit its markdown exactly as written. Switch it off or
  press Escape to return to the rendered cell. Clicking outside the table also returns it to normal.
- Tab moves across, and Return moves down. Hold Shift to go back. Moving past the last cell with Tab or
  past the last row with Return adds a row. Press Escape or click outside to finish.

## Use it in a browser

Open <https://jorgeper.github.io/doc/>. Your files stay on your
computer: the page reads and writes them there and sends them nowhere.

- **Chrome and Edge** save back to the file you opened, notice when another app changes it, and can save
  automatically. The browser asks once whether doc may change the file.
- **Safari and Firefox** do not let a page write to a file, so saving downloads a copy to your downloads
  folder each time.
- **Pictures** kept beside the file show a button in their place until you choose the folder the file is in:
  a page is given one file, not what is around it. Some browsers word that as "uploading" the folder; nothing
  is uploaded.
- The menu is the button in the top corner. ⌘O, ⌘S, ⇧⌘S, ⌘F and ⌘, work as in the app (Ctrl in place of ⌘
  outside the Mac); New and Close are in the menu only, because browsers keep ⌘N and ⌘W for themselves.

## Install it

Download `doc.dmg` from the [releases](https://github.com/jorgeper/doc/releases), open it, and drag doc into
Applications. Before the first open, see [First launch on macOS](#first-launch-on-macos) below.

## Build it (on a Mac)

Needs [Bun](https://bun.sh) and Xcode's command line tools (`xcode-select --install`).

```sh
mac/build.sh
open build/doc.app
```

To open a file from the terminal: `open -a build/doc.app notes.md`.

`mac/dmg.sh` builds the app and packs it as `build/doc.dmg`, a disk image to install it from.

### First launch on macOS

doc isn't signed with an Apple Developer ID or notarized, so Gatekeeper blocks the first open of a copy
that was downloaded. Depending on your macOS version it says *"Apple could not verify 'doc' is free of
malware"* or *"'doc' is damaged and can't be opened"*. Neither means the download is broken; it is how
Gatekeeper words it for unsigned apps. Click **Cancel** or **Done** (not Move to Trash), then clear the
quarantine flag:

```sh
xattr -dr com.apple.quarantine /Applications/doc.app
```

Or, when macOS offers it: System Settings → Privacy & Security → scroll to *"doc" was blocked…* →
**Open Anyway**. It is a one-time step for each copy you download. A copy you built yourself on the same
Mac opens without it.

The pages use the CSS `light-dark()` function, which needs Safari 17.5 or later on the Mac.

## Work on the editor (anywhere)

### Standalone: no installation or server

Download [`standalone/doc.html`](standalone/doc.html) using GitHub's **Download raw file** button, then
double-click it. The editor, settings, icons and fonts are all in that one file. It works offline, with no
Bun, Node.js or local server. It can also be uploaded to a static website as-is.

Opening and saving still follow the browser's file permissions: browsers without direct file access
download a copy when you save. Pictures beside a markdown file still require choosing its folder.

### Source: develop and build with Bun

The editor is a web page, so most work on it needs no Mac:

```sh
bun install
bun run dev         # the web version in a browser; add ?sample to the address for a file to try
bun test            # what the live preview hides and shows
bun test ./tests/table-view.browser.ts   # exercise the table editor in an installed copy of Chrome
bun test ./tests/standalone.browser.ts   # check the standalone file offline in Chrome
bun run typecheck
bun run build       # the pages as plain files in dist/web/, which the app carries
bun run build:standalone  # rebuild standalone/doc.html from the same source
bun run preview     # serves dist/web/ as built
```

In a browser there is no app around the page, so the page does the app's part itself (`web/browser.ts`):
that is the web version.

After changing the editor, run `bun run build:standalone` and commit `standalone/doc.html` too, so the
downloadable copy stays in sync. The build workflow also includes a fresh `doc.html` in its artifacts
and tagged releases.

### Deploy the web version

`scripts/deploy-web.sh` builds the pages and puts them on the `gh-pages` branch, which GitHub Pages serves at
<https://jorgeper.github.io/doc/>. Nothing deploys by itself: the site changes when this is run.

```sh
scripts/deploy-web.sh             # the newest tag
scripts/deploy-web.sh v0.2.0      # that tag
scripts/deploy-web.sh --list      # what is deployed, and the deploys before it
scripts/deploy-web.sh --rollback  # the pages of the deploy before this one
scripts/deploy-web.sh --here      # this checkout as it is: work in progress
```

## What is where

| | |
|---|---|
| `web/live.ts` | The live preview: which markdown characters are hidden, and what stands in for bullets, tasks, rules and pictures. |
| `web/table.ts` | Reading tables and keeping the rendered cells in sync with the document. |
| `web/table-view.ts`, `web/table-view.css` | Editable cells, keyboard navigation and floating row and column buttons. |
| `web/table-edit.ts`, `web/table-inline.ts` | Writing changes to rows, columns and formatted words back to markdown. |
| `web/main.ts` | The editor's page, and `window.doc`, which the app drives it through. |
| `web/host.ts` | The messages between the pages and the app, and the settings. |
| `web/browser.ts` | The web version: what the app does around the page, done by the page in a browser. |
| `web/pictures.ts` | Where a picture's path leads in the folder chosen in a browser. |
| `web/editor.css` | The editor's look, from tofu's tokens. |
| `web/settings.*` | The settings window's page. |
| `mac/Sources/` | The app: the window, the menus, opening and saving, the settings window. |
| `mac/build.sh` | Builds `build/doc.app`. |
| `scripts/deploy-web.sh` | Deploys the web version to GitHub Pages. |
| `scripts/build-standalone.ts` | Bundles the same editor into one offline HTML file. |
| `standalone/doc.html` | Ready-to-open editor; no installation or server needed. |
| `art/` | Icon drafts. `web/icon.svg` and `mac/icon.png` are the one in use. |

## Not there yet

- A table inside a list or a quote is shown as its markdown; one on its own lines is drawn as a grid.
- Code blocks are not coloured by language.
