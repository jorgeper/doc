# Changelog

What changed for the people who use doc, newest first.

## Unreleased

### Added

- Download `standalone/doc.html` and double-click it to use the editor offline, with its settings, icons
  and fonts included. No Bun, installation or local server is needed.

## 0.1.0-beta.1 - 2026-12-16

### Added

- Click a table cell to edit it in place while the table stays rendered. Floating buttons add or remove
  rows and columns. Tab and Return move between cells. Turn on **Raw** to see and edit the table's markdown.

## 0.1.0-alpha.7 - 2026-12-06

### Added

- doc now works in a browser, with nothing to install: open a markdown file from your computer, edit it and
  save it. In Chrome and Edge it saves back to the file, tells you when another app changes it, and can save
  automatically; in Safari and Firefox saving downloads a copy. On an iPhone or iPad, Open… lets you pick a
  markdown file from the Files app. Pictures kept beside the file show once you choose the folder it is in.
  The menu and the settings are behind the button in the top corner.

## 0.1.0-alpha.6 - 2026-12-05

### Added

- When another app changes the file that is open, a banner at the top of the window says so, with a button to
  reload the file and one to keep what is in the window. It also says when the file was moved or deleted.
- Doc's face on the "Nothing open" page changes while you drag a file over the window: his mouth goes round.

### Changed

- A file changed by another app is no longer reloaded by itself: the banner asks first.

### Fixed

- Saving no longer replaces changes another app made to the file without a word. doc asks first, and you can
  save yours as another file, replace the file, or cancel. A file that is saved automatically is left alone
  until you answer the banner.
