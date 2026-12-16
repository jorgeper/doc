import { resolve } from "node:path";

const root = new URL("../", import.meta.url).pathname;

async function bundle(path: string): Promise<string> {
  const result = await Bun.build({
    entrypoints: [resolve(root, "web", path)],
    target: "browser",
    format: "iife",
    minify: true,
    plugins: [{
      name: "inline-fonts",
      setup(build) {
        build.onResolve({ filter: /\.woff2$/ }, async (args) => {
          const font = await Bun.file(resolve(args.resolveDir, args.path)).arrayBuffer();
          return { path: `data:font/woff2;base64,${Buffer.from(font).toString("base64")}`, external: true };
        });
      },
    }],
  });
  if (!result.success) throw new AggregateError(result.logs, `Could not bundle ${path}`);
  if (result.outputs.length !== 1) throw new Error(`Expected one inline bundle for ${path}`);
  return result.outputs[0]!.text();
}

async function page(name: string): Promise<string> {
  return new HTMLRewriter()
    .on('script[src]', {
      async element(element) {
        const code = await bundle(element.getAttribute("src")!);
        element.replace(`<script type="module">${code.replace(/<\/script/gi, "<\\/script")}</script>`, { html: true });
      },
    })
    .on('link[rel="stylesheet"]', {
      async element(element) {
        const css = await bundle(element.getAttribute("href")!);
        element.replace(`<style>${css.replace(/<\/style/gi, "<\\/style")}</style>`, { html: true });
      },
    })
    .on('link[rel="icon"], img[src]', {
      async element(element) {
        const attribute = element.tagName === "link" ? "href" : "src";
        const file = Bun.file(resolve(root, "web", element.getAttribute(attribute)!));
        element.setAttribute(attribute, `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`);
      },
    })
    .transform(new Response(Bun.file(resolve(root, "web", name))))
    .text();
}

const settings = await page("settings.html");
const editor = await page("index.html");
const html = editor.replace(
  "<head>",
  `<head><script>window.docSettingsPage=${JSON.stringify(settings).replaceAll("<", "\\u003c")};</script>`,
);
const out = resolve(root, "standalone/doc.html");
await Bun.write(out, html);
console.log(`${out}: ${Math.round(Buffer.byteLength(html) / 1024)} KB, ready to open without a server`);
