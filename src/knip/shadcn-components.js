/**
 * @module knip/shadcn-components Finds the folder where the shadcn CLI copies UI components (shadcn/ui, ReUI and
 * other registries), whose parts stay exported even when the project does not use them yet.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/** Config the shadcn CLI writes in the root of the project. */
const SHADCN_CONFIG_FILE = "components.json";

/** Subfolder of `aliases.components` where shadcn puts UI components when `aliases.ui` is not set. */
const DEFAULT_UI_SUBFOLDER = "ui";

/** Configs whose `compilerOptions.paths` define the import aliases shadcn writes, in the order shadcn reads them. */
const ALIAS_CONFIG_FILES = ["tsconfig.json", "jsconfig.json"];

/** Wildcard that ends a `paths` pattern and its targets (`"@/*": ["./src/*"]`). */
const PATHS_WILDCARD = "*";

/**
 * Folders an alias may point to when no `paths` pattern matches it, in the order shadcn's templates map them
 * (`"@/*": ["./src/*"]` in Vite and TanStack Start, `"@/*": ["./*"]` in Next.js without `src`).
 */
const FALLBACK_ALIAS_TARGET_FOLDERS = ["src", ""];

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
 * Reads the `paths` aliases of the project's TypeScript or JavaScript config, following `extends`.
 * @param {string} projectDirectory - Folder of the project.
 * @returns {{ paths: Record<string, string[]>, baseDirectory: string } | undefined} Aliases and the folder their
 * targets are relative to, or `undefined` when no config declares `paths`.
 */
function readPathAliases(projectDirectory) {
  for (const fileName of ALIAS_CONFIG_FILES) {
    const configPath = path.join(projectDirectory, fileName);
    if (!existsSync(configPath)) {
      continue;
    }
    const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
    if (error !== undefined) {
      continue;
    }
    const { options } = ts.parseJsonConfigFileContent(config, ts.sys, projectDirectory, undefined, configPath);
    if (options.paths !== undefined) {
      // `pathsBasePath` is the folder of the config that declares `paths`, which `baseUrl` overrides.
      const pathsBasePath = /** @type {{ pathsBasePath?: unknown }} */ (options).pathsBasePath;
      const baseDirectory = options.baseUrl ?? (typeof pathsBasePath === "string" ? pathsBasePath : projectDirectory);
      return { paths: options.paths, baseDirectory };
    }
  }
  return undefined;
}

/**
 * Matches an alias against a `paths` pattern with one `*`.
 * @param {string} alias - Alias, such as `@/components/ui`.
 * @param {string} pattern - Pattern, such as `@/*`.
 * @returns {{ prefixLength: number, captured: string } | undefined} Length of the pattern's prefix and the text the
 * `*` captures, or `undefined` when the pattern has no `*` or does not match.
 */
function matchWildcardPattern(alias, pattern) {
  const wildcardIndex = pattern.indexOf(PATHS_WILDCARD);
  if (wildcardIndex === -1) {
    return undefined;
  }
  const prefix = pattern.slice(0, wildcardIndex);
  const suffix = pattern.slice(wildcardIndex + PATHS_WILDCARD.length);
  const matches =
    alias.length >= prefix.length + suffix.length && alias.startsWith(prefix) && alias.endsWith(suffix);
  return matches ? { prefixLength: prefix.length, captured: alias.slice(prefix.length, alias.length - suffix.length) } : undefined;
}

/**
 * Resolves an import alias to the folders of the one `paths` pattern TypeScript picks for it: the exact pattern if
 * there is one, else the `*` pattern with the longest prefix. Only that pattern's targets are candidates, in order.
 * @param {string} alias - Alias, such as `@/components/ui`.
 * @param {{ paths: Record<string, string[]>, baseDirectory: string }} aliases - The project's `paths`.
 * @returns {string[]} Absolute candidate folders, in the order of the winning pattern's targets.
 */
function resolveAlias(alias, aliases) {
  const exactTargets = aliases.paths[alias];
  if (exactTargets !== undefined) {
    return exactTargets.map((target) => path.resolve(aliases.baseDirectory, target));
  }
  /** @type {{ prefixLength: number, captured: string, targets: string[] } | undefined} */
  let winner;
  for (const [pattern, targets] of Object.entries(aliases.paths)) {
    const match = matchWildcardPattern(alias, pattern);
    if (match !== undefined && (winner === undefined || match.prefixLength > winner.prefixLength)) {
      winner = { ...match, targets };
    }
  }
  if (winner === undefined) {
    return [];
  }
  const { captured, targets } = winner;
  return targets.map((target) => path.resolve(aliases.baseDirectory, target.replace(PATHS_WILDCARD, captured)));
}

/**
 * Tells whether a path is an existing folder.
 * @param {string} folderPath - Absolute path.
 * @returns {boolean} Whether it is a folder.
 */
function isFolder(folderPath) {
  return existsSync(folderPath) && statSync(folderPath).isDirectory();
}

/**
 * Finds the folder of the components the shadcn CLI copies into the project. Those files keep every part of the
 * component exported (`AlertTitle`, `AlertDescription`...), so pages can use them when they need them. The alias of
 * `components.json` is resolved through the `paths` of `tsconfig.json` (or `jsconfig.json`); without `paths`, through
 * the folders shadcn's templates use.
 * @param {string} projectDirectory - Folder of the project.
 * @returns {string | undefined} Folder relative to the project, with `/` separators, or `undefined` when the project
 * has no shadcn config or the folder does not exist.
 */
export function findShadcnComponentsFolder(projectDirectory) {
  const alias = readUiAlias(projectDirectory);
  if (alias === undefined) {
    return undefined;
  }
  const aliases = readPathAliases(projectDirectory);
  const resolvedFolders = aliases === undefined ? [] : resolveAlias(alias, aliases);
  const candidates =
    resolvedFolders.length > 0
      ? resolvedFolders
      : FALLBACK_ALIAS_TARGET_FOLDERS.map((folder) =>
          path.join(projectDirectory, folder, alias.replace(ALIAS_PREFIX_PATTERN, "")),
        );
  const componentsFolder = candidates.find((candidate) => isFolder(candidate));
  if (componentsFolder === undefined) {
    return undefined;
  }
  const relativeFolder = path.relative(projectDirectory, componentsFolder);
  // A folder outside the project is not analyzed by knip, so there is nothing to ignore.
  return relativeFolder.startsWith("..") || path.isAbsolute(relativeFolder)
    ? undefined
    : relativeFolder.split(path.sep).join("/");
}
