/**
 * @module knip/bun-subcommands Finds the Bun subcommands a project runs that knip does not know, so it does not
 * report them as missing executables.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { listModuleFiles } from "./project-files.js";

/**
 * Subcommands of the `bun` CLI (from `bun --help`, Bun 1.4) that knip 6 leaves out of its list of Bun commands:
 * knip reads `bun lint` as the `lint` executable and reports it as an unlisted binary.
 */
const BUN_SUBCOMMANDS_UNKNOWN_TO_KNIP = ["lint", "fmt", "compile", "a"];

/** Folder of the GitHub Actions workflows, whose `run` steps knip also reads. */
const WORKFLOWS_FOLDER = ".github/workflows";

/** Folder of the composite actions of a repository, whose `run` steps knip also reads. */
const ACTIONS_FOLDER = ".github/actions";

/** Extensions of workflow files. */
const WORKFLOW_FILE_PATTERN = /\.ya?ml$/u;

/** Names of the file that defines a composite action. */
const ACTION_FILE_NAMES = new Set(["action.yml", "action.yaml"]);

/** Quotes a string literal may use in JavaScript. */
const QUOTE = "[\"'`]";

/**
 * Builds the pattern of a `bun <subcommand>` command: `bun` as a word, then the subcommand and a word boundary that is
 * not the start of a longer name (`bun lint:fix` runs a script, not the subcommand). A quote also bounds it, for YAML
 * steps written as `run: "bun lint"`.
 * @param {string} subcommand - Bun subcommand.
 * @returns {RegExp} Pattern.
 */
function bunCommandPattern(subcommand) {
  return new RegExp(String.raw`(?:^|[\s;&|("'])bun\s+${subcommand}(?=$|[\s;&|)"'])`, "mu");
}

/**
 * Builds the pattern of code that passes the subcommand to `bun` as an argument, as `spawnSync("bun", ["lint"])` or
 * `Bun.spawn(["bun", "lint"])`, which knip also reads.
 * @param {string} subcommand - Bun subcommand.
 * @returns {RegExp} Pattern.
 */
function bunSpawnPattern(subcommand) {
  return new RegExp(String.raw`${QUOTE}bun${QUOTE}\s*,\s*\[?\s*${QUOTE}${subcommand}${QUOTE}`, "u");
}

/**
 * Lists the files under a folder whose name matches a test.
 * @param {string} folder - Folder to walk.
 * @param {(fileName: string) => boolean} isWanted - Test on the file name.
 * @returns {string[]} Absolute paths.
 */
function listFiles(folder, isWanted) {
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((relativePath) => isWanted(path.basename(relativePath)))
    .map((relativePath) => path.join(folder, relativePath));
}

/**
 * Reads the workflows and composite actions of a project.
 * @param {string} projectDirectory - Folder of the project.
 * @returns {string[]} Contents of each file.
 */
function readWorkflowFiles(projectDirectory) {
  return [
    ...listFiles(path.join(projectDirectory, WORKFLOWS_FOLDER), (fileName) => WORKFLOW_FILE_PATTERN.test(fileName)),
    ...listFiles(path.join(projectDirectory, ACTIONS_FOLDER), (fileName) => ACTION_FILE_NAMES.has(fileName)),
  ].map((filePath) => readFileSync(filePath, "utf8"));
}

/**
 * Lists the Bun subcommands unknown to knip that the project runs: from its scripts, its workflows and composite
 * actions, or its code. A subcommand that is also the name of a script is left out: knip expands `bun lint` to that
 * script and never reports it, and it hints to remove an ignored binary nothing reports.
 * @param {string} projectDirectory - Folder of the project.
 * @param {Record<string, string>} scripts - Scripts of the project's `package.json`.
 * @returns {string[]} Subcommands for knip's `ignoreBinaries`.
 */
export function listUsedBunSubcommandsUnknownToKnip(projectDirectory, scripts) {
  const candidates = BUN_SUBCOMMANDS_UNKNOWN_TO_KNIP.filter((subcommand) => !Object.hasOwn(scripts, subcommand));
  const commandSources = [...Object.values(scripts), ...readWorkflowFiles(projectDirectory)];
  const codeSources = listModuleFiles(projectDirectory).map((filePath) => readFileSync(filePath, "utf8"));
  return candidates.filter(
    (subcommand) =>
      commandSources.some((source) => bunCommandPattern(subcommand).test(source)) ||
      codeSources.some((source) => bunSpawnPattern(subcommand).test(source)),
  );
}
