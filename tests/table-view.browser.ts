/* The browser owns the caret in a cell. Run this with Chrome installed, using
   bun test ./tests/table-view.browser.ts. The ordinary unit tests need no browser. */

import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import editor from "../web/index.html";
import type { Doc } from "../web/main.ts";

const sample = "Plan\n\n| Day | Walk |\n|---|---|\n| Sun | A [lake](map.md) walk |\n| Sat | **Ridge** |\n\nEnd";

test("the same rendered table handles text, keyboard navigation and structural edits", async () => {
  const browser = await chromium.launch({ channel: "chrome" });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, routes: { "/": editor } });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server.url + "?sample");
    await page.waitForFunction(() => !!(window as unknown as { doc?: Doc }).doc?.text());
    await page.evaluate((s) => (window as unknown as { doc: Doc }).doc.open(s), sample);
    await page.evaluate(() => document.fonts.ready);
    const text = () => page.evaluate(() => (window as unknown as { doc: Doc }).doc.text());
    const field = page.locator(".doc-cell-active");
    const action = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const key = (name: string) => page.keyboard.press(name);
    const link = page.locator("table .doc-link");
    const before = await link.boundingBox();
    await link.dblclick();
    expect(await link.boundingBox()).toEqual(before);
    expect(await text()).toBe(sample);
    expect(await field.textContent()).toBe("A lake walk");
    const raw = page.getByRole("switch", { name: "Raw Markdown" });
    expect(await raw.isChecked()).toBe(false);
    await raw.click();
    await page.locator(".doc-table-switch[aria-checked=true]").waitFor();
    expect(await raw.isChecked()).toBe(true);
    expect(await page.locator(".cm-line.doc-table").allTextContents()).toEqual(sample.split("\n").slice(2, 6));
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("lake");
    expect(await text()).toBe(sample);
    await raw.click();
    expect(await field.textContent()).toBe("A lake walk");
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("lake");
    expect(await text()).toBe(sample);
    await page.keyboard.type("forest lake");
    expect(await link.textContent()).toBe("forest lake");
    expect(await text()).toBe(sample.replace("[lake]", "[forest lake]"));

    await key("Enter");
    expect(await field.locator("strong").textContent()).toBe("Ridge");
    await key("ControlOrMeta+a");
    await page.keyboard.type("High ridge");
    expect(await field.locator("strong").textContent()).toBe("High ridge");
    const revised = await text();
    expect(revised).toContain("**High ridge**");

    await action("Insert row below");
    expect(await field.textContent()).toBe("");
    await page.keyboard.type("Map | key");
    expect(await text()).toContain("|  | Map \\| key |");
    await action("Remove row");
    expect(await text()).toBe(revised);
    await key("ControlOrMeta+z");
    expect(await field.textContent()).toBe("Map | key");
    await key("ControlOrMeta+Shift+z");
    expect(await text()).toBe(revised);

    await action("Insert column to the left");
    expect(await field.evaluate((el) => el.tagName)).toBe("TH");
    await page.keyboard.type("Time");
    expect(await text()).toContain("| Day | Time | Walk |");
    await action("Remove column");
    expect(await text()).toBe(revised);
    await key("Escape");
    expect(await field.count()).toBe(0);
    expect(await page.locator("table").count()).toBe(1);
    await key("ArrowLeft");
    expect(await field.textContent()).toBe("High ridge");
    expect(await text()).toBe(revised);

    await key("ControlOrMeta+f");
    await page.locator(".cm-search input[name=search]").waitFor();
    await page.keyboard.type("ridge");
    await key("Enter");
    await field.waitFor({ timeout: 2000 });
    await key("Escape");
    await page.locator(".doc-cell-active:focus").waitFor({ timeout: 2000 });
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("ridge");
    await page.keyboard.type("pass");
    expect(await text()).toBe(revised.replace("High ridge", "High pass"));

    // Toggle an individual table. Source and cell edits share undo, even across a view change.
    const two = sample + "\n\n" + sample;
    await page.evaluate((s) => (window as unknown as { doc: Doc }).doc.open(s), two);
    await page.locator("table strong").last().dblclick();
    await raw.click();
    await page.locator(".doc-table-switch[aria-checked=true]").waitFor();
    expect(await page.locator("table").count()).toBe(1);
    await page.keyboard.type("Hill");
    const hill = sample + "\n\n" + sample.replace("Ridge", "Hill");
    expect(await text()).toBe(hill);
    await key("Escape");
    expect(await page.locator("table").count()).toBe(2);
    expect(await field.locator("strong").textContent()).toBe("Hill");
    await key("ControlOrMeta+z");
    expect(await text()).toBe(two);
    expect(await field.locator("strong").textContent()).toBe("Ridge");
    await key("ControlOrMeta+Shift+z");
    expect(await text()).toBe(hill);
    expect(await raw.isChecked()).toBe(false);

    // Spaces still on screen in an empty cell mustn't move the raw caret past the end of the file.
    const empty = "| a | b |\n|---|---|\n| x |  |";
    await page.evaluate((s) => (window as unknown as { doc: Doc }).doc.open(s), empty);
    await page.locator("td").last().click();
    await page.keyboard.type("       ");
    await raw.click();
    await page.locator(".doc-table-switch[aria-checked=true]").waitFor();
    expect(await text()).toBe(empty);
    await page.keyboard.type("y");
    expect(await text()).toBe(empty.replace("|  |", "| y |"));
    await raw.click();
    expect(await field.textContent()).toBe("y");
    expect(errors).toEqual([]);
  } finally {
    await server.stop(true);
    await browser.close();
  }
}, 15000);
