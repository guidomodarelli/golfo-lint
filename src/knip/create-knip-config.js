/** @module knip/create-knip-config Defaults for knip, the unused files, exports and dependencies finder. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { listUsedBunSubcommandsUnknownToKnip } from "./bun-subcommands.js";
import { listChildProcessCommands } from "./child-process-calls.js";
import { listScriptFilesUnresolvedFromCode } from "./code-launched-scripts.js";
import { listModuleFiles, MODULE_EXTENSIONS } from "./project-files.js";
import { findShadcnComponentsFolder } from "./shadcn-components.js";

/**
 * @typedef {object} KnipConfig
 * @property {Record<string, boolean> | boolean} [ignoreExportsUsedInFile] - Export kinds that may stay exported
 * while only their own file uses them.
 * @property {string[]} [ignore] - Files to leave out of the report.
 * @property {string[]} [ignoreDependencies] - Dependencies to leave out of the report.
 * @property {string[]} [ignoreBinaries] - Executables to leave out of the report.
 * @property {string[]} [ignoreUnresolved] - Unresolved imports to leave out of the report.
 * @property {string[]} [entry] - Entry files, when knip's plugins do not find them.
 * @property {string[]} [project] - Files that make up the project.
 * @property {Record<string, string[]>} [ignoreIssues] - Issue types to leave out of the report, by file glob.
 */

/** Folders and names of the entry files knip uses when a config sets none: `{index,cli,main}` in the root and `src`. */
const KNIP_DEFAULT_ENTRY_FOLDERS = ["", "src"];
const KNIP_DEFAULT_ENTRY_NAMES = ["index", "cli", "main"];

/** Folders that hold the code of the golfo projects, searched for imports of the packages a runtime provides. */
const SOURCE_FOLDERS = ["app", "pages", "src", "components", "lib", "hooks", "worker", "workers", "functions", "test", "tests"];

/**
 * Configs of `@golfo/rp`, which knip has no plugin for: `golfo-rp create-version` imports the file and reads its
 * exports (`ci`, the default config).
 */
const GOLFO_RP_CONFIG_FILES = ["golfo-rp.config.js", "golfo-rp.config.cjs", "golfo-rp.config.mjs", "golfo-rp.config.ts"];

/**
 * Packages Next.js resolves by itself: `server-only` and `client-only` work without installing them, and the
 * Next.js docs make installing them optional.
 */
const NEXT_BUILT_IN_PACKAGES = ["server-only", "client-only"];

/**
 * Prefix of the modules the Cloudflare Workers runtime provides (`cloudflare:workers`, `cloudflare:sockets`,
 * `cloudflare:test`). They are not npm packages, but knip reads `cloudflare:workers` as the package `cloudflare` and
 * reports it as an unlisted dependency.
 */
const CLOUDFLARE_RUNTIME_MODULE_PREFIX = "cloudflare:";

/** Package name knip derives from the Cloudflare runtime modules. */
const CLOUDFLARE_RUNTIME_PACKAGE = "cloudflare";

/** Configs of Wrangler, the Cloudflare Workers CLI, in the root of a project that deploys to Workers. */
const WRANGLER_CONFIG_FILES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];

/** Packages that make a project a Cloudflare Workers project: Wrangler and the `@cloudflare/*` tooling. */
const CLOUDFLARE_PACKAGE_PATTERN = /^(?:wrangler|@cloudflare\/.+)$/u;

/**
 * Issue types left out of the report for the components the shadcn CLI copies: they export every part, used or not.
 */
const SHADCN_COMPONENT_IGNORED_ISSUES = ["exports", "types"];

/** Package that makes a project a Next.js app. */
const NEXT_PACKAGE = "next";

/** Package of the Playwright test runner. */
const PLAYWRIGHT_PACKAGE = "@playwright/test";

/**
 * Playwright configs: the default `playwright.config.ts` and the ones a project keeps for other suites
 * (`playwright.ui.config.ts`), which a script passes with `--config` and knip's Playwright plugin does not find.
 */
const PLAYWRIGHT_CONFIG_PATTERN = /^playwright(?:\.[\w-]+)?\.config\.[cm]?[jt]s$/u;

/**
 * Entry files that tools other than knip's plugins load, kept only when they exist:
 * - `open-next.config.ts`, read by OpenNext when it builds a Next.js app for Cloudflare;
 * - the scripts `@golfo/rp` writes to `.golfo-rp/` (`vercel.json` runs `.golfo-rp/vercel-ignore-build.mjs`);
 * - `scripts/`, Node.js scripts that people and CI jobs run by path (`node scripts/configure-cors.mjs`);
 * - the dependency-cruiser and Stylelint configs in JavaScript, which `golfo-lint architecture` and `golfo-lint styles`
 *   load. knip's plugin for each tool finds them only when the project depends on the tool (`toolPackage`); a
 *   project that runs it through golfo-lint does not, and knip hints that the entry is redundant when it does.
 * @type {{ path: string, pattern: string, toolPackage?: string }[]}
 */
const TOOL_ENTRY_FILES = [
  { path: "open-next.config.ts", pattern: "open-next.config.ts" },
  { path: ".golfo-rp", pattern: ".golfo-rp/*.{js,cjs,mjs}" },
  { path: "scripts", pattern: `scripts/**/*.{${MODULE_EXTENSIONS.join(",")}}` },
  ...[".dependency-cruiser.js", ".dependency-cruiser.cjs", ".dependency-cruiser.mjs"].map((fileName) => ({
    path: fileName,
    pattern: fileName,
    toolPackage: "dependency-cruiser",
  })),
  ...[
    ".stylelintrc.js",
    ".stylelintrc.cjs",
    ".stylelintrc.mjs",
    "stylelint.config.js",
    "stylelint.config.cjs",
    "stylelint.config.mjs",
    "stylelint.config.ts",
  ].map((fileName) => ({ path: fileName, pattern: fileName, toolPackage: "stylelint" })),
];

/** Dependency fields where a project declares the packages it uses. */
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies"];

/**
 * Defaults of the shared knip config. Types and interfaces may be exported from the file that uses them,
 * since exporting them documents a contract; any other unused export is reported.
 * @type {KnipConfig}
 */
export const KNIP_DEFAULTS = {
  ignoreExportsUsedInFile: { interface: true, type: true },
};

/**
 * Reads a project's `package.json`.
 * @param {string} projectDirectory - Folder with the project's `package.json`.
 * @returns {Record<string, unknown>} Manifest, empty when there is none.
 */
function readManifest(projectDirectory) {
  const manifestPath = path.join(projectDirectory, "package.json");
  return existsSync(manifestPath)
    ? /** @type {Record<string, unknown>} */ (JSON.parse(readFileSync(manifestPath, "utf8")))
    : {};
}

/**
 * Reads the packages a project declares in any dependency field.
 * @param {Record<string, unknown>} manifest - The project's `package.json`.
 * @returns {Set<string>} Declared package names.
 */
function readDeclaredPackages(manifest) {
  return new Set(
    DEPENDENCY_FIELDS.flatMap((field) => {
      const dependencies = manifest[field];
      return typeof dependencies === "object" && dependencies !== null ? Object.keys(dependencies) : [];
    }),
  );
}

/**
 * Reads the scripts of a project.
 * @param {Record<string, unknown>} manifest - The project's `package.json`.
 * @returns {Record<string, string>} Scripts by name, empty when there are none.
 */
function readScripts(manifest) {
  const { scripts } = manifest;
  return typeof scripts === "object" && scripts !== null ? /** @type {Record<string, string>} */ (scripts) : {};
}

/**
 * Lists the entry files a project needs besides the ones knip's plugins find: its `@golfo/rp` config and the files
 * of `TOOL_ENTRY_FILES` that exist, along with knip's own defaults, which an `entry` option would otherwise replace.
 * @param {string} projectDirectory - Folder of the project.
 * @param {string[]} projectEntries - Entry patterns the project adds.
 * @param {Set<string>} declaredPackages - Packages the project declares.
 * @returns {string[] | undefined} Entry patterns, or `undefined` to keep knip's defaults.
 */
function listEntryFiles(projectDirectory, projectEntries, declaredPackages) {
  const golfoRpConfig = GOLFO_RP_CONFIG_FILES.find((fileName) => existsSync(path.join(projectDirectory, fileName)));
  const toolEntries = TOOL_ENTRY_FILES.filter(
    (entry) =>
      existsSync(path.join(projectDirectory, entry.path)) &&
      (entry.toolPackage === undefined || !declaredPackages.has(entry.toolPackage)),
  ).map((entry) => entry.pattern);
  const extraEntries = [...(golfoRpConfig === undefined ? [] : [golfoRpConfig]), ...toolEntries, ...projectEntries];
  if (extraEntries.length === 0) {
    return undefined;
  }
  // Only the default entries that exist: knip hints to remove patterns that match nothing.
  const defaultEntries = KNIP_DEFAULT_ENTRY_FOLDERS.flatMap((folder) =>
    KNIP_DEFAULT_ENTRY_NAMES.flatMap((name) =>
      MODULE_EXTENSIONS.map((extension) => path.posix.join(folder, `${name}.${extension}`)),
    ),
  ).filter((entryFile) => existsSync(path.join(projectDirectory, entryFile)));
  return [...defaultEntries, ...extraEntries];
}

/**
 * Lists the Playwright configs in the root of a project that uses Playwright.
 * @param {string} projectDirectory - Folder of the project.
 * @param {Set<string>} declaredPackages - Packages the project declares.
 * @returns {string[]} Config files, empty when there are none or the project does not use Playwright.
 */
function listPlaywrightConfigs(projectDirectory, declaredPackages) {
  if (!declaredPackages.has(PLAYWRIGHT_PACKAGE)) {
    return [];
  }
  return readdirSync(projectDirectory).filter((fileName) => PLAYWRIGHT_CONFIG_PATTERN.test(fileName));
}


/**
 * Reads the source files of the project's code folders.
 * @param {string} projectDirectory - Folder of the project.
 * @returns {string[]} Contents of each module.
 */
function readSources(projectDirectory) {
  return SOURCE_FOLDERS.flatMap((folder) => listModuleFiles(path.join(projectDirectory, folder))).map((filePath) =>
    readFileSync(filePath, "utf8"),
  );
}

/**
 * Tells whether a source imports a module whose specifier starts with a prefix, in either kind of quotes.
 * @param {string[]} sources - Contents of the project's modules.
 * @param {string} specifierPrefix - Start of the specifier, or the whole specifier.
 * @returns {boolean} Whether any source mentions it.
 */
function mentionsSpecifier(sources, specifierPrefix) {
  return sources.some((source) => source.includes(`"${specifierPrefix}`) || source.includes(`'${specifierPrefix}`));
}

/**
 * Tells whether a project deploys to Cloudflare Workers: it has a Wrangler config or depends on Cloudflare tooling.
 * @param {string} projectDirectory - Folder of the project.
 * @param {Set<string>} declaredPackages - Packages the project declares.
 * @returns {boolean} Whether it is a Workers project.
 */
function isCloudflareWorkersProject(projectDirectory, declaredPackages) {
  return (
    WRANGLER_CONFIG_FILES.some((fileName) => existsSync(path.join(projectDirectory, fileName))) ||
    [...declaredPackages].some((packageName) => CLOUDFLARE_PACKAGE_PATTERN.test(packageName))
  );
}

/**
 * Lists the packages a runtime provides that the project imports: the Next.js built-in packages in a Next.js app and
 * the Cloudflare runtime modules in a Workers project. Only those are ignored, and only when the project does not
 * declare them: knip hints to remove an ignored dependency that nothing uses.
 * @param {string} projectDirectory - Folder of the project.
 * @param {Set<string>} declaredPackages - Packages the project declares.
 * @returns {string[]} Imported runtime packages.
 */
function listImportedRuntimePackages(projectDirectory, declaredPackages) {
  const isNextProject = declaredPackages.has(NEXT_PACKAGE);
  const isWorkersProject =
    !declaredPackages.has(CLOUDFLARE_RUNTIME_PACKAGE) && isCloudflareWorkersProject(projectDirectory, declaredPackages);
  if (!isNextProject && !isWorkersProject) {
    return [];
  }
  const sources = readSources(projectDirectory);
  return [
    ...(isNextProject ? NEXT_BUILT_IN_PACKAGES.filter((packageName) => mentionsSpecifier(sources, packageName)) : []),
    ...(isWorkersProject && mentionsSpecifier(sources, CLOUDFLARE_RUNTIME_MODULE_PREFIX) ? [CLOUDFLARE_RUNTIME_PACKAGE] : []),
  ];
}

/**
 * Leaves the unused exports of the shadcn components out of the report, on top of the project's own `ignoreIssues`.
 * @param {string} projectDirectory - Folder of the project.
 * @param {Record<string, string[]>} [projectIgnoreIssues] - Issues the project ignores.
 * @returns {Record<string, string[]> | undefined} Issues to ignore, or `undefined` when there are none.
 */
function buildIgnoreIssues(projectDirectory, projectIgnoreIssues) {
  const componentsFolder = findShadcnComponentsFolder(projectDirectory);
  if (componentsFolder === undefined) {
    return projectIgnoreIssues;
  }
  const componentsGlob = `${componentsFolder}/**`;
  // A project entry for the same glob adds its issue types to the shared ones instead of replacing them.
  const issueTypes = new Set([...SHADCN_COMPONENT_IGNORED_ISSUES, ...(projectIgnoreIssues?.[componentsGlob] ?? [])]);
  return { ...projectIgnoreIssues, [componentsGlob]: [...issueTypes] };
}

/**
 * Builds a knip config from the shared defaults, to export from `knip.config.js`. It adds as entries the `@golfo/rp`
 * config, the files other tools load (`TOOL_ENTRY_FILES`) and every Playwright config; in a Next.js project, it
 * accepts `server-only` and `client-only` without declaring them; in a Cloudflare Workers project, the runtime modules
 * (`cloudflare:workers`); it accepts the Bun subcommands knip does not know (`bun lint`, `bun fmt`), the unused
 * parts of the components the shadcn CLI copies and the files of the scripts that code in a subfolder launches, which
 * knip resolves from that subfolder.
 * @param {KnipConfig & Record<string, unknown>} [overrides] - Project values that replace the defaults; `entry`,
 * `ignoreDependencies`, `ignoreBinaries`, `ignoreUnresolved` and `ignoreIssues` add to the defaults instead.
 * @param {{ projectDirectory?: string }} [options] - Folder of the project (default: the current one).
 * @returns {KnipConfig & Record<string, unknown>} knip config.
 */
export function createKnipConfig(overrides = {}, options = {}) {
  const projectDirectory = options.projectDirectory ?? process.cwd();
  const manifest = readManifest(projectDirectory);
  const declaredPackages = readDeclaredPackages(manifest);
  const ignoreDependencies = [
    ...listImportedRuntimePackages(projectDirectory, declaredPackages),
    ...(overrides.ignoreDependencies ?? []),
  ];
  const scripts = readScripts(manifest);
  const modules = listModuleFiles(projectDirectory).map((filePath) => ({
    filePath,
    commands: listChildProcessCommands(filePath, readFileSync(filePath, "utf8")),
  }));
  const ignoreBinaries = [
    ...listUsedBunSubcommandsUnknownToKnip(
      projectDirectory,
      scripts,
      modules.flatMap((module) => module.commands),
    ),
    ...(overrides.ignoreBinaries ?? []),
  ];
  const ignoreUnresolved = [
    ...listScriptFilesUnresolvedFromCode(projectDirectory, scripts, modules),
    ...(overrides.ignoreUnresolved ?? []),
  ];
  const ignoreIssues = buildIgnoreIssues(projectDirectory, overrides.ignoreIssues);
  const entry = listEntryFiles(projectDirectory, overrides.entry ?? [], declaredPackages);
  const playwrightConfigs = listPlaywrightConfigs(projectDirectory, declaredPackages);
  return {
    ...KNIP_DEFAULTS,
    ...(playwrightConfigs.length > 0 ? { playwright: { config: playwrightConfigs } } : {}),
    ...overrides,
    ...(entry === undefined ? {} : { entry }),
    ...(ignoreDependencies.length > 0 ? { ignoreDependencies } : {}),
    ...(ignoreBinaries.length > 0 ? { ignoreBinaries } : {}),
    ...(ignoreUnresolved.length > 0 ? { ignoreUnresolved } : {}),
    ...(ignoreIssues === undefined ? {} : { ignoreIssues }),
  };
}
