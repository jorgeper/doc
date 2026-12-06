# Working on doc

doc is a small, fast markdown editor for the Mac: a thin Swift app around one web page, which is also the web
version when it is opened in a browser. The
[README](README.md) says how to build it, how to work on the editor, and what is where.

## How work is done here

This project follows the `spacemonkey-*` skills (spacemonkey-start, spacemonkey-done, spacemonkey-issues, spacemonkey-release, spacemonkey-deploy).
They read this table. `spacemonkey-setup` wrote it; change a row by hand when it is wrong.

| | |
|---|---|
| Kind | client app |
| Worktrees | `../doc-work/<slug>` (beside the main checkout), on the branch `work/<slug>` |
| After making a worktree | `bun install --frozen-lockfile` |
| Check a change | `bun run typecheck`, then the nearest test file |
| Check before landing | `bun run typecheck`, then `bun test` |
| Try a change | `bun run dev` for the editor in a browser (add `?sample` to the address for a file to try); `mac/build.sh`, then `open build/doc.app` for the app itself |
| Channels | alpha, beta, stable |
| Version is kept in | the tag, `package.json` and `mac/Info.plist` (`CFBundleShortVersionString`); the two files hold the number without the channel (`0.1.0` for `v0.1.0-alpha.5`) |
| Release | push the tag; the `build` workflow makes the GitHub release with `doc.dmg` and `SHA256SUMS.txt`, marked as a pre-release when the tag has a hyphen |
| Deploy | The web version only, to <https://jorgeper.github.io/doc/> (the Mac app is not deployed: it is the release's `doc.dmg`). Newest tag: `scripts/deploy-web.sh`. A tag: `scripts/deploy-web.sh v0.2.0`. List: `scripts/deploy-web.sh --list`. Roll back: `scripts/deploy-web.sh --rollback` (nothing is lost: the pages keep no data). Work in progress, only when asked for in those words: `scripts/deploy-web.sh --here`, run in its worktree. |
