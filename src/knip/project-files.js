/** @module knip/project-files Lists the JavaScript and TypeScript modules of a project. */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

/** Extensions of JavaScript and TypeScript modules. */
export const MODULE_EXTENSIONS = ["js", "cjs", "mjs", "jsx", "ts", "cts", "mts", "tsx"];

/** Folders never searched: dependencies and build output. Hidden folders (`.git`, `.next`) are skipped too. */
const SKIPPED_FOLDERS = new Set(["node_modules", "dist", "build", "out", "coverage"]);

/**
 * Lists the module files under a folder, skipping dependencies, build output and hidden folders.
 * @param {string} folder - Folder to walk.
 * @returns {string[]} Absolute paths.
 */
export function listModuleFiles(folder) {
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      return SKIPPED_FOLDERS.has(entry.name) || entry.name.startsWith(".") ? [] : listModuleFiles(entryPath);
    }
    return MODULE_EXTENSIONS.includes(path.extname(entry.name).slice(1)) ? [entryPath] : [];
  });
}
