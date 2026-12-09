import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyRuntimePatch, STATIC_CACHE_URL_KEYS, VINEXT_RUNTIME_PATCHES } from "../scripts/vinext-runtime-patches.mjs";

const vinextFile = (relative) =>
  path.join(path.dirname(fileURLToPath(import.meta.resolve("vinext/server/prod-server"))), relative);

// The expression the patch puts after `relativePath:`, run with the given path module.
function patchedRelativePath(pathModule, base, file) {
  const expression = STATIC_CACHE_URL_KEYS.replace.replace(/^relativePath:\s*/u, "").replace(/,$/u, "");
  return new Function("path", "base", "batch", "j", `return ${expression};`)(pathModule, base, [file], 0);
}

test("every vinext runtime patch matches the installed vinext exactly once", async () => {
  const source = await readFile(vinextFile("static-file-cache.js"), "utf8");
  assert.match(vinextFile("static-file-cache.js"), STATIC_CACHE_URL_KEYS.file);
  const patched = applyRuntimePatch(source, STATIC_CACHE_URL_KEYS);
  assert.ok(patched.includes(STATIC_CACHE_URL_KEYS.replace));
  assert.ok(!patched.includes(STATIC_CACHE_URL_KEYS.find));
  assert.equal(VINEXT_RUNTIME_PATCHES.length, 1);
});

test("static file cache keys use URL slashes on Windows and stay the same elsewhere", () => {
  assert.equal(
    patchedRelativePath(path.win32, "C:\\Program Files\\Skill Control\\dist\\client", "C:\\Program Files\\Skill Control\\dist\\client\\assets\\index-abc.css"),
    "assets/index-abc.css",
  );
  assert.equal(
    patchedRelativePath(path.posix, "/Applications/Skill Control.app/dist/client", "/Applications/Skill Control.app/dist/client/assets/index-abc.css"),
    "assets/index-abc.css",
  );
  // Without the patch, Windows keys kept backslashes and never matched a browser request.
  assert.equal(path.win32.relative("C:\\d\\client", "C:\\d\\client\\assets\\a.css"), "assets\\a.css");
});

test("a patch that no longer matches fails loudly", () => {
  assert.throws(() => applyRuntimePatch("relativePath: somethingElse,", STATIC_CACHE_URL_KEYS), /expected 1 match, found 0/u);
});
