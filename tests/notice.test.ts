/* What the banner says when the open file changes on disk. */

import { expect, test } from "bun:test";
import { noticeWords } from "../web/notice.ts";

test("a changed file with nothing unsaved here offers a plain reload", () => {
  const words = noticeWords({ kind: "changed", unsaved: false });
  expect(words.text).toBe("This file has changed on disk.");
  expect(words.reload).toBe("Reload");
});

test("a changed file with unsaved changes here says that reloading loses them", () => {
  const words = noticeWords({ kind: "changed", unsaved: true });
  expect(words.text).toContain("your changes here are not saved");
  expect(words.reload).toBe("Reload and lose mine");
  expect(words.keep).toBe("Keep mine");
});

test("a file that is gone has nothing to reload", () => {
  const words = noticeWords({ kind: "gone" });
  expect(words.reload).toBeUndefined();
  expect(words.text).toContain("moved or deleted");
});
