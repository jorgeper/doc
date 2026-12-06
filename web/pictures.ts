/* Where a picture named with a path is, inside the folder a person chose for the browser to read. */

/** The parts of a picture's path from the top of the chosen folder, given where the open file is in it
    (`base`: the folders down to the file, none when it is at the top). Nothing for a path that leads out of
    the folder, or that starts from the top of the disk. */
export function pathIn(base: readonly string[], src: string): string[] | undefined {
  const path = src.replace(/[?#].*$/, "");
  if (path.startsWith("/")) return undefined;
  const parts = [...base];
  for (const written of path.split("/")) {
    let part = written;
    try {
      part = decodeURIComponent(written);
    } catch {
      // Not an encoded name: it is read as it is written.
    }
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return undefined;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.length > 0 ? parts : undefined;
}

/** A file as a folder's listing knows it: enough to tell whether it is the one that is open. */
export type Listed = { path: string[]; size: number; lastModified: number };

/** Where the open file is in a listing of the chosen folder: the folders down to it. Nothing when it is not
    there, or when two files could be it. */
export function baseOf(
  listing: readonly Listed[],
  open: { name: string; size: number; lastModified: number } | undefined,
): string[] | undefined {
  if (!open) return undefined;
  const same = listing.filter(
    (file) => file.path[file.path.length - 1] === open.name && file.size === open.size && file.lastModified === open.lastModified,
  );
  return same.length === 1 ? same[0]!.path.slice(0, -1) : undefined;
}
