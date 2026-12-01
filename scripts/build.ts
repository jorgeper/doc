/* `bun run build`: the editor's and the settings window's pages as plain files in dist/web/, which the Mac app
   carries inside it. */

import { cp, rm } from "node:fs/promises";

const root = new URL("../", import.meta.url).pathname;
const out = `${root}dist/web`;
await rm(out, { recursive: true, force: true });

// Fonts stay files beside the pages, so a page loads only the alphabets it shows.
const result = await Bun.build({
  entrypoints: [`${root}web/index.html`, `${root}web/settings.html`],
  outdir: out,
  minify: true,
  external: ["*.woff2"],
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

await cp(`${root}node_modules/tofu/src/fonts`, `${out}/fonts`, { recursive: true });

// Bun marks the pages' stylesheet and script `crossorigin`, which asks for them the way a page asks another
// site. The app serves everything from the one place, under its own scheme, so the mark is taken off.
for (const page of ["index.html", "settings.html"]) {
  const html = await Bun.file(`${out}/${page}`).text();
  await Bun.write(`${out}/${page}`, html.replaceAll(" crossorigin", ""));
}

for (const o of result.outputs) console.log(`${o.path.slice(out.length + 1).padEnd(28)} ${Math.round(o.size / 1024)} KB`);
