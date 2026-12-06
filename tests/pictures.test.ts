/* Where a picture's path leads in the folder chosen in a browser. */

import { expect, test } from "bun:test";
import { baseOf, pathIn } from "../web/pictures.ts";

test("a path is read from the folder the file is in", () => {
  expect(pathIn([], "cat.png")).toEqual(["cat.png"]);
  expect(pathIn([], "./img/cat.png")).toEqual(["img", "cat.png"]);
  expect(pathIn(["notes"], "img/cat.png")).toEqual(["notes", "img", "cat.png"]);
});

test("a path can go up, as far as the folder that was chosen", () => {
  expect(pathIn(["notes", "2026"], "../img/cat.png")).toEqual(["notes", "img", "cat.png"]);
  expect(pathIn(["notes"], "../../cat.png")).toBeUndefined();
  expect(pathIn([], "../cat.png")).toBeUndefined();
});

test("a path from the top of the disk is not in the folder", () => {
  expect(pathIn([], "/Users/me/cat.png")).toBeUndefined();
});

test("a name written for an address is read as the file's name", () => {
  expect(pathIn([], "my%20cat.png")).toEqual(["my cat.png"]);
  expect(pathIn([], "cat.png?raw=1#top")).toEqual(["cat.png"]);
  expect(pathIn([], "100%.png")).toEqual(["100%.png"]);
});

test("a path that names nothing leads nowhere", () => {
  expect(pathIn([], "")).toBeUndefined();
  expect(pathIn(["notes"], "..")).toBeUndefined();
});

test("the open file is found in the folder by its name, size and date", () => {
  const listing = [
    { path: ["readme.md"], size: 10, lastModified: 1 },
    { path: ["notes", "readme.md"], size: 20, lastModified: 2 },
  ];
  expect(baseOf(listing, { name: "readme.md", size: 20, lastModified: 2 })).toEqual(["notes"]);
  expect(baseOf(listing, { name: "readme.md", size: 10, lastModified: 1 })).toEqual([]);
});

test("a file that is not in the folder, or could be either of two, is not found", () => {
  const listing = [
    { path: ["a", "readme.md"], size: 10, lastModified: 1 },
    { path: ["b", "readme.md"], size: 10, lastModified: 1 },
  ];
  expect(baseOf(listing, { name: "readme.md", size: 10, lastModified: 1 })).toBeUndefined();
  expect(baseOf(listing, { name: "other.md", size: 10, lastModified: 1 })).toBeUndefined();
  expect(baseOf(listing, undefined)).toBeUndefined();
});
