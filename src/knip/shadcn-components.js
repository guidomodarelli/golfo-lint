/**
 * @module knip/shadcn-components Finds the folder where the shadcn CLI copies UI components (shadcn/ui, ReUI and
 * other registries), whose parts stay exported even when the project does not use them yet.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** Config the shadcn CLI writes in the root of the project. */
const SHADCN_CONFIG_FILE = "components.json";

/** Subfolder of `aliases.components` where shadcn puts UI components when `aliases.ui` is not set. */
const DEFAULT_UI_SUBFOLDER = "ui";

/**
 * Folders an import alias may point to, in the order shadcn's templates map them in `tsconfig.json`
 * (`"@/*": ["./src/*"]` in Vite and TanStack Start, `"@/*": ["./*"]` in Next.js without `src`).
 */
const ALIAS_TARGET_FOLDERS = ["src", ""];

/** Leading segment of an import alias, such as `@/` or `~/`, which is not a folder. */
const ALIAS_PREFIX_PATTERN = /^[@~#][^/]*\//u;

/**
 * Reads the alias of the UI components from `components.json`.
 * @param {string} projectDirectory - Folder of the project.
 * @returns {string | undefined} Alias, such as `@/components/ui`, or `undefined` without a shadcn config.
 */
function readUiAlias(projectDirectory) {
  const configPath = path.join(projectDirectory, SHADCN_CONFIG_FILE);
  if (!existsSync(configPath)) {
    return undefined;
  }
  const config = /** @type {{ aliases?: { ui?: unknown, components?: unknown } }} */ (
    JSON.parse(readFileSync(configPath, "utf8"))
  );
  const { ui, components } = config.aliases ?? {};
  if (typeof ui === "string") {
    return ui;
  }
  return typeof components === "string" ? `${components}/${DEFAULT_UI_SUBFOLDER}` : undefined;
}

/**
 * Finds the folder of the components the shadcn CLI copies into the project. Those files keep every part of the
 * component exported (`AlertTitle`, `AlertDescription`...), so pages can use them when they need them.
 * @param {string} projectDirectory - Folder of the project.
 * @returns {string | undefined} Folder relative to the project, with `/` separators, or `undefined` when the project
 * has no shadcn config or the folder does not exist.
 */
export function findShadcnComponentsFolder(projectDirectory) {
  const alias = readUiAlias(projectDirectory);
  if (alias === undefined) {
    return undefined;
  }
  const aliasPath = alias.replace(ALIAS_PREFIX_PATTERN, "");
  return ALIAS_TARGET_FOLDERS.map((folder) => path.posix.join(folder, aliasPath)).find((folder) => {
    const absolutePath = path.join(projectDirectory, folder);
    return existsSync(absolutePath) && statSync(absolutePath).isDirectory();
  });
}
