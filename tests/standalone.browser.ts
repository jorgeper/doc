/* Run with bun test ./tests/standalone.browser.ts and Chrome installed.
   BROWSER_CHANNEL=msedge uses Edge instead. */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type Browser, chromium } from "playwright-core";
import editor from "../web/index.html";
import settings from "../web/settings.html";

let browser: Browser;
let directory: string;
let url: string;

beforeAll(async () => {
  const build = Bun.spawn(["bun", "run", "build:standalone"], { cwd: resolve(import.meta.dir, ".."), stdout: "ignore" });
  if (await build.exited !== 0) throw new Error("Standalone build failed");
  directory = await mkdtemp(resolve(tmpdir(), "doc-standalone-"));
  const file = resolve(directory, "doc.html");
  await copyFile(resolve(import.meta.dir, "../standalone/doc.html"), file);
  url = pathToFileURL(file).href;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chrome" });
});

afterAll(async () => {
  await browser?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

for (const storage of [true, false]) {
  test(`a standalone file edits, opens, saves and changes settings offline (storage: ${storage})`, async () => {
    const context = await browser.newContext({ offline: true });
    try {
      await context.addInitScript((storage) => {
        Object.defineProperty(window, "showOpenFilePicker", { value: undefined });
        Object.defineProperty(window, "showSaveFilePicker", { value: undefined });
        if (!storage) {
          Object.defineProperty(window, "localStorage", {
            get() { throw new DOMException("Storage disabled", "SecurityError"); },
          });
        }

      }, storage);
      const page = await context.newPage();
      const errors: string[] = [];
      const requests: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("request", (request) => requests.push(request.url()));
      await page.goto(url);
      await page.getByRole("button", { name: "New", exact: true }).click();
      const editor = page.locator(".cm-content");
      await editor.pressSequentially("Offline words");
      expect(await editor.innerText()).toBe("Offline words");

      const menu = () => page.getByRole("button", { name: "Menu", exact: true }).click();
      await menu();
      await page.getByRole("menuitem", { name: "Settings" }).click();
      const frame = page.frameLocator('iframe[title="Settings"]');
      await frame.getByRole("button", { name: "Dark", exact: true }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
      await frame.locator('input[data-key="wordCount"]').check();
      await page.waitForFunction(() => !document.querySelector<HTMLElement>("#count")?.hidden);
      expect(await page.locator("#count").textContent()).toBe("2 words");
      await frame.getByRole("button", { name: "Dark", exact: true }).press("Escape");
      await page.locator(".doc-settings").waitFor({ state: "detached" });
      await menu();
      await page.getByRole("menuitem", { name: "Settings" }).click();
      expect(await frame.getByRole("button", { name: "Dark", exact: true }).getAttribute("aria-pressed")).toBe("true");
      await page.getByRole("button", { name: "Close", exact: true }).click();

      await menu();
      const choosing = page.waitForEvent("filechooser");
      await page.getByRole("menuitem", { name: /^Open/ }).click();
      const chooser = await choosing;
      await chooser.setFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Local note\n\nOriginal words") });
      await page.getByRole("button", { name: "Don't Save", exact: true }).click();
      await page.waitForFunction(() => document.title === "notes.md");
      await editor.click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type(" revised");
      await menu();
      const downloading = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: /^Save (?!As)/ }).click();
      const download = await downloading;
      expect(download.suggestedFilename()).toBe("notes.md");
      const path = await download.path();
      expect(await Bun.file(path!).text()).toBe("# Local note\n\nOriginal words revised");
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => [...document.fonts].filter((font) => font.status === "error").length)).toBe(0);
      expect(errors).toEqual([]);
      expect(requests.filter((request) => !request.startsWith("data:") && !request.startsWith("blob:"))).toEqual([url]);
    } finally {
      await context.close();
    }
  }, 30000);
}

for (const standalone of [false, true]) {
  test(`settings work when hosted (standalone: ${standalone})`, async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      routes: {
        "/": standalone ? new Response(Bun.file(resolve(import.meta.dir, "../standalone/doc.html"))) : editor,
        "/settings.html": settings,
      },
    });
    const page = await browser.newPage();
    try {
      await page.goto(server.url.href);
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      await page.getByRole("menuitem", { name: "Settings" }).click();
      const frame = page.frameLocator('iframe[title="Settings"]');
      await frame.getByRole("button", { name: "Dark", exact: true }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
      await frame.getByRole("button", { name: "Dark", exact: true }).press("Escape");
      await page.locator(".doc-settings").waitFor({ state: "detached" });
    } finally {
      await page.close();
      await server.stop(true);
    }
  }, 15000);
}
