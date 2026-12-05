/* What the banner at the top of the page says when the open file is changed, moved or deleted by something
   other than doc. */

export type Notice =
  /** The file holds other words now. `unsaved`: there are changes typed here that are not saved. */
  | { kind: "changed"; unsaved: boolean }
  /** The file is no longer where it was. */
  | { kind: "gone" };

export type Words = {
  text: string;
  /** The button that takes the file's words in place of the ones here; none when there is no file to read. */
  reload?: string;
  /** The button that keeps the words here. */
  keep: string;
};

export function noticeWords(notice: Notice): Words {
  if (notice.kind === "gone") {
    return { text: "This file was moved or deleted. Saving puts it back here.", keep: "OK" };
  }
  if (notice.unsaved) {
    return {
      text: "This file has changed on disk, and your changes here are not saved.",
      reload: "Reload and lose mine",
      keep: "Keep mine",
    };
  }
  return { text: "This file has changed on disk.", reload: "Reload", keep: "Keep this one" };
}
