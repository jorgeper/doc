#!/usr/bin/env bash
# Deploys the web version of doc: builds the pages and puts them on the `gh-pages` branch, which GitHub Pages
# serves at https://jorgeper.github.io/doc/. Each deploy is one commit there, so the branch is the list of
# what was deployed, and rolling back is one more commit that holds the pages of the one before.
#
#   scripts/deploy-web.sh             the newest tag
#   scripts/deploy-web.sh v0.2.0      that tag
#   scripts/deploy-web.sh --here      the checkout this is run in, as it is (work in progress)
#   scripts/deploy-web.sh --list      what is deployed, and the deploys before it
#   scripts/deploy-web.sh --rollback  the pages of the deploy before this one
set -euo pipefail

branch=gh-pages
site=https://jorgeper.github.io/doc/
root=$(git rev-parse --show-toplevel)
cd "$root"

has_branch() { git fetch --quiet origin "$branch" 2>/dev/null; }

case "${1:-}" in
  --list)
    has_branch || { echo "Nothing is deployed: there is no $branch branch yet."; exit 0; }
    echo "Deployed at $site:"
    git show "origin/$branch:version.json"
    echo
    echo "Deploys, newest first:"
    git log --format='  %cd  %s' --date=format:'%Y-%m-%d %H:%M' -10 "origin/$branch"
    exit 0
    ;;
  --rollback)
    has_branch || { echo "Nothing is deployed: there is no $branch branch yet." >&2; exit 1; }
    before=$(git rev-parse --verify --quiet "origin/$branch~1") || { echo "There is no deploy before this one." >&2; exit 1; }
    was=$(git log -1 --format=%s "$before")
    commit=$(git commit-tree "$before^{tree}" -p "origin/$branch" -m "Roll back to: ${was#Deploy }")
    git push --quiet origin "$commit:refs/heads/$branch"
    echo "Rolled back. Deployed now:"
    git show "$commit:version.json"
    exit 0
    ;;
esac

work=$(mktemp -d)
cleanup() {
  git worktree remove --force "$work/src" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

if [ "${1:-}" = "--here" ]; then
  # The checkout as it is, with what is not committed: named so that it cannot be taken for a release.
  src=$root
  version=$(git describe --tags --always --dirty)
else
  tag=${1:-$(git tag --sort=-creatordate | head -1)}
  git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null || { echo "There is no tag named '$tag'." >&2; exit 1; }
  # Built from the tag itself, in a checkout of its own, whatever is in this one.
  git worktree add --quiet --detach "$work/src" "$tag"
  src=$work/src
  version=$tag
fi

(cd "$src" && bun install --frozen-lockfile >/dev/null && bun run typecheck && bun test && bun run build)

mkdir "$work/site"
cp -R "$src/dist/web/." "$work/site/"
# GitHub Pages serves the files as they are.
touch "$work/site/.nojekyll"
printf '{ "version": "%s", "commit": "%s", "deployed": "%s" }\n' \
  "$version" "$(git -C "$src" rev-parse --short HEAD)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$work/site/version.json"

# The commit is made from the built files alone, without touching this checkout or its index.
export GIT_INDEX_FILE=$work/index
git --work-tree="$work/site" add --all --force
tree=$(git write-tree)
unset GIT_INDEX_FILE
if has_branch; then
  commit=$(git commit-tree "$tree" -p "origin/$branch" -m "Deploy $version")
else
  commit=$(git commit-tree "$tree" -m "Deploy $version")
fi
git push --quiet origin "$commit:refs/heads/$branch"

echo "Deployed $version to $site (it takes GitHub a minute to show it)."
