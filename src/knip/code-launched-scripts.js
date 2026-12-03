/**
 * @module knip/code-launched-scripts Finds the files of `package.json` scripts that the project's code launches from
 * a subfolder, which knip reports as unresolved imports.
 *
 * knip reads the commands a module launches (`spawnSync("bun", ["run", "deploy:staging", "--dry-run"])`) and, when
 * the call forwards arguments to a `package.json` script, expands that script. It resolves the files of the expanded
 * script from the module's folder, but a package manager runs scripts from the folder of `package.json`: launched from
 * `scripts/deploy.test.ts`, `bun scripts/deploy.ts` is reported as the unresolved `scripts/deploy.ts`, a file that
 * exists.
 */
import { existsSync, statSync } from "node:fs";
import path from "node:path";

/** Package managers whose `run` subcommand runs a `package.json` script. */
const PACKAGE_MANAGERS = ["bun", "npm", "pnpm", "yarn"];

/** Package managers that also run a script without `run` (`bun deploy`, `pnpm deploy`, `yarn deploy`). */
const PACKAGE_MANAGERS_WITHOUT_RUN = new Set(["bun", "pnpm", "yarn"]);

/** Runtime whose `bun <file>` command knip resolves as an import of that file. */
const BUN = "bun";

/** Package manager whose script arguments go after `--` (`npm run seed -- --dry-run`). */
const NPM = "npm";

/** Subcommand that runs a `package.json` script. */
const RUN_SUBCOMMAND = "run";

/** Separator between a command's own options and the arguments it forwards. */
const ARGUMENTS_SEPARATOR = "--";

/** Separators of the commands of a shell line, and of its words. */
const COMMAND_SEPARATOR_PATTERN = /&&|\|\||[;|&]/u;
const WORD_SEPARATOR_PATTERN = /\s+/u;

/** Quotes around a word of a command. */
const SURROUNDING_QUOTES_PATTERN = /^["']|["']$/gu;

/** Quotes a string literal may use in JavaScript, and any other character. */
const QUOTE = "[\"'`]";
const NOT_QUOTE = "[^\"'`]";

/** A package manager launched from code with its arguments in an array, as `spawnSync("bun", ["run", ...])`. */
const SPAWN_CALL_PATTERN = new RegExp(
  String.raw`${QUOTE}(${PACKAGE_MANAGERS.join("|")})${QUOTE}\s*,\s*\[([^\]]*)\]`,
  "gu",
);

/** A string literal inside an argument array. */
const STRING_LITERAL_PATTERN = new RegExp(`${QUOTE}(${NOT_QUOTE}*)${QUOTE}`, "gu");

/** A whole command launched from code as one string, as `execSync("bun run deploy --dry-run")`. */
const COMMAND_STRING_PATTERN = new RegExp(
  String.raw`(?:exec|execSync)\s*\(\s*${QUOTE}((?:${PACKAGE_MANAGERS.join("|")})\s${NOT_QUOTE}+)${QUOTE}`,
  "gu",
);

/**
 * @typedef {object} ScriptRun
 * @property {string} scriptName - Script of `package.json` the command runs.
 * @property {string[]} forwardedArguments - Arguments the command passes to the script.
 */

/**
 * Reads which script a package manager command runs and the arguments it forwards, as knip does.
 * @param {string[]} words - Package manager and its arguments.
 * @param {Record<string, string>} scripts - Scripts of `package.json`.
 * @returns {ScriptRun | undefined} Script run, or `undefined` when the command does not run a script.
 */
function readScriptRun(words, scripts) {
  const [packageManager, first, second] = words;
  if (packageManager === undefined || !PACKAGE_MANAGERS.includes(packageManager)) {
    return undefined;
  }
  const usesRun = first === RUN_SUBCOMMAND;
  const scriptName = usesRun ? second : first;
  if (scriptName === undefined || !Object.hasOwn(scripts, scriptName)) {
    return undefined;
  }
  if (!usesRun && !PACKAGE_MANAGERS_WITHOUT_RUN.has(packageManager)) {
    return undefined;
  }
  const afterScript = words.slice(words.indexOf(scriptName) + 1);
  const forwardedArguments =
    packageManager === NPM
      ? afterScript.slice(afterScript.indexOf(ARGUMENTS_SEPARATOR) + 1 || afterScript.length)
      : afterScript.filter((word) => word !== ARGUMENTS_SEPARATOR);
  return { scriptName, forwardedArguments };
}

/**
 * Splits a shell command into words without their quotes.
 * @param {string} command - One command of a shell line.
 * @returns {string[]} Words.
 */
function splitWords(command) {
  return command
    .trim()
    .split(WORD_SEPARATOR_PATTERN)
    .map((word) => word.replaceAll(SURROUNDING_QUOTES_PATTERN, ""))
    .filter((word) => word.length > 0);
}

/**
 * Lists the files knip resolves when it expands a script with forwarded arguments, following the scripts it runs
 * (`bun run deploy staging`). knip only expands a script that receives arguments, and appends them to its command.
 * @param {ScriptRun} scriptRun - Script and its forwarded arguments.
 * @param {Record<string, string>} scripts - Scripts of `package.json`.
 * @param {string} projectDirectory - Folder of `package.json`.
 * @param {Set<string>} [expanded] - Scripts already expanded, which knip does not expand again.
 * @returns {string[]} Paths as the script writes them, of files that exist relative to the project.
 */
function listExpandedScriptFiles(scriptRun, scripts, projectDirectory, expanded = new Set()) {
  const { scriptName, forwardedArguments } = scriptRun;
  if (forwardedArguments.length === 0 || expanded.has(scriptName)) {
    return [];
  }
  expanded.add(scriptName);
  const commands = (scripts[scriptName] ?? "").split(COMMAND_SEPARATOR_PATTERN);
  return commands.flatMap((command, index) => {
    const words = [...splitWords(command), ...(index === commands.length - 1 ? forwardedArguments : [])];
    const nestedRun = readScriptRun(words, scripts);
    if (nestedRun !== undefined) {
      return listExpandedScriptFiles(nestedRun, scripts, projectDirectory, expanded);
    }
    // The file `bun <file>` runs, its first argument that is not an option: knip resolves it as an import and reports
    // it when it is missing. It reads `bun run <file>` as a binary, and other runners (`node <file>`) as entries.
    const [runner, ...runnerArguments] = words;
    const runFile = runnerArguments.find((word) => !word.startsWith("-"));
    if (runner !== BUN || runFile === undefined || runFile === RUN_SUBCOMMAND || !runFile.includes("/")) {
      return [];
    }
    const filePath = path.join(projectDirectory, runFile);
    return existsSync(filePath) && statSync(filePath).isFile() ? [runFile] : [];
  });
}

/**
 * Lists the script runs a module launches from its code.
 * @param {string} source - Module source.
 * @param {Record<string, string>} scripts - Scripts of `package.json`.
 * @returns {ScriptRun[]} Script runs.
 */
function listLaunchedScriptRuns(source, scripts) {
  const fromArguments = [...source.matchAll(SPAWN_CALL_PATTERN)].map(([, packageManager, argumentList]) => [
    packageManager,
    ...[...argumentList.matchAll(STRING_LITERAL_PATTERN)].map(([, argument]) => argument),
  ]);
  const fromCommands = [...source.matchAll(COMMAND_STRING_PATTERN)].map(([, command]) => splitWords(command));
  return [...fromArguments, ...fromCommands]
    .map((words) => readScriptRun(words, scripts))
    .filter((scriptRun) => scriptRun !== undefined);
}

/**
 * Lists the script files knip reports as unresolved because a module in a subfolder launches their script with
 * arguments: those the script names relative to the project, which do not exist relative to the module's folder.
 * @param {string} projectDirectory - Folder of `package.json`.
 * @param {Record<string, string>} scripts - Scripts of `package.json`.
 * @param {{ filePath: string, source: string }[]} modules - The project's modules and their sources.
 * @returns {string[]} Paths for knip's `ignoreUnresolved`, as the scripts write them.
 */
export function listScriptFilesUnresolvedFromCode(projectDirectory, scripts, modules) {
  const unresolved = new Set(
    modules.flatMap(({ filePath, source }) => {
      const moduleFolder = path.dirname(filePath);
      return listLaunchedScriptRuns(source, scripts)
        .flatMap((scriptRun) => listExpandedScriptFiles(scriptRun, scripts, projectDirectory))
        .filter((scriptFile) => !existsSync(path.join(moduleFolder, scriptFile)));
    }),
  );
  return [...unresolved];
}
