/* `bun run preview`: serves the built pages in dist/web/ as the Mac app would show them, to look at in a
   browser. Run `bun run build` first. */

const root = new URL("../dist/web/", import.meta.url).pathname;
const server = Bun.serve({
  // Only this machine can reach it unless HOST names another of its addresses.
  hostname: process.env.HOST ?? "localhost",
  port: Number(process.env.PORT ?? 4321),
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const file = Bun.file(root + (path === "/" ? "index.html" : path.slice(1)));
    return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
  },
});
console.log(`http://${server.hostname}:${server.port}/?sample`);
