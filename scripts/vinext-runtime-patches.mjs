// Fixes applied to vinext's production server while it is bundled into desktop/runtime
// (scripts/build-desktop-runtime.mjs). Each patch must match exactly once, and every patch
// must be used, so a vinext upgrade that changes the code fails the build instead of
// shipping without the fix.
import { readFile } from "node:fs/promises";

/**
 * vinext's StaticFileCache keys every built file by `"/" + path.relative(clientDir, file)`.
 * On Windows that gives "/assets\\index-abc.css", while browsers ask for
 * "/assets/index-abc.css": every script and stylesheet answered 404, so the app showed
 * unstyled server-rendered HTML stuck on 扫描中… (still the case in vinext 1.4.8).
 * The patch turns the relative path into URL form; on macOS and Linux it changes nothing.
 */
export const STATIC_CACHE_URL_KEYS = {
  name: "static-file-cache: URL-style keys on Windows",
  file: /[\\/]vinext[\\/]dist[\\/]server[\\/]static-file-cache\.js$/u,
  find: "relativePath: path.relative(base, batch[j]),",
  replace: 'relativePath: path.relative(base, batch[j]).split(path.sep).join("/"),',
};

export const VINEXT_RUNTIME_PATCHES = [STATIC_CACHE_URL_KEYS];

/**
 * Applies `patch` to `source`. Throws when the text to replace is not there exactly once.
 * @param {string} source
 * @param {{ name: string, find: string, replace: string }} patch
 * @returns {string}
 */
export function applyRuntimePatch(source, patch) {
  const count = source.split(patch.find).length - 1;
  if (count !== 1) {
    throw new Error(`vinext patch "${patch.name}" expected 1 match, found ${count}; check the vinext version.`);
  }
  return source.replace(patch.find, () => patch.replace);
}

/**
 * An esbuild plugin that patches the matching vinext files, plus `assertApplied()` to call
 * after the build: it throws when a patch's file was never bundled (moved or renamed).
 * @param {typeof VINEXT_RUNTIME_PATCHES} patches
 */
export function vinextRuntimePatches(patches = VINEXT_RUNTIME_PATCHES) {
  const applied = new Set();
  const plugin = {
    name: "vinext-runtime-patches",
    setup(build) {
      // esbuild runs this filter as a Go regular expression, which has no `u` flag.
      build.onLoad({ filter: /[\\/]vinext[\\/]dist[\\/].*\.js$/ }, async (args) => {
        const matching = patches.filter((patch) => patch.file.test(args.path));
        if (!matching.length) return undefined;
        let contents = await readFile(args.path, "utf8");
        for (const patch of matching) {
          contents = applyRuntimePatch(contents, patch);
          applied.add(patch.name);
        }
        return { contents, loader: "js" };
      });
    },
  };
  const assertApplied = () => {
    const missing = patches.filter((patch) => !applied.has(patch.name));
    if (missing.length) {
      throw new Error(`vinext patches not applied: ${missing.map((patch) => patch.name).join(", ")}`);
    }
  };
  return { plugin, assertApplied };
}
