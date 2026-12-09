/**
 * The service writes paths in the home folder as "~/…" everywhere: in scans, plans and
 * saved state, where they also work as identifiers. Only the window turns them into the
 * form this system's users know. macOS and Linux keep "~/…"; Windows shows the full path
 * with its drive letter and backslashes (C:\Users\name\.agents\skills), so a path can be
 * read, and pasted into File Explorer, as is.
 */

/** Where "~" is: given by the desktop app to its own window on Windows (hooks/usePlatform). */
export interface PathHost {
  platform: string;
  home: string;
}

const isWindows = (host: PathHost | null | undefined): host is PathHost =>
  Boolean(host && host.platform === "win32" && host.home);

const toBackslashes = (value: string) => value.replace(/\//gu, "\\");

/** One path as this system writes it. Anything that is not a home or drive path stays as is. */
export function displayPath(value: string, host: PathHost | null | undefined): string {
  if (!isWindows(host) || typeof value !== "string") return value;
  const home = host.home.replace(/[\\/]+$/u, "");
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) return `${home}\\${toBackslashes(value.slice(2))}`;
  if (/^[A-Za-z]:[\\/]/u.test(value)) return toBackslashes(value);
  return value;
}

// A "~/…" path inside a sentence: runs until whitespace, a quote, a bracket or Chinese
// punctuation. A sentence-ending "." or "," right after it is not part of the path.
const HOME_PATH_IN_TEXT = /~[\\/][^\s"'`<>()（）[\]【】「」，。、；：！？]*/gu;

/** Every "~/…" path inside free text (messages, notes) as this system writes it. */
export function displayPathsInText(text: string, host: PathHost | null | undefined): string {
  if (!isWindows(host) || typeof text !== "string" || !text.includes("~")) return text;
  return text.replace(HOME_PATH_IN_TEXT, (match) => {
    const trailing = /[.,]+$/u.exec(match)?.[0] || "";
    const pathPart = trailing ? match.slice(0, -trailing.length) : match;
    return `${displayPath(pathPart, host)}${trailing}`;
  });
}
