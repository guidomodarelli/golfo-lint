/**
 * @module knip/child-process-calls Reads the commands a module launches through `node:child_process`, the calls knip
 * reads as scripts: `exec`/`execSync` with the command in a string, and `spawn`/`spawnSync`/`execFile`/`execFileSync`
 * with the executable and an array of arguments.
 */
import path from "node:path";
import ts from "typescript";

/** Modules whose functions launch processes. */
const CHILD_PROCESS_MODULES = new Set(["child_process", "node:child_process"]);

/** Functions that receive the whole command as one string. */
const COMMAND_METHODS = new Set(["exec", "execSync"]);

/** Functions that receive the executable and its arguments apart (`fork` runs a module, not a command). */
const FILE_METHODS = new Set(["spawn", "spawnSync", "execFile", "execFileSync"]);

/** Separator of the words of a command string. */
const WORD_SEPARATOR_PATTERN = /\s+/u;

/** Text that a module must contain to import `child_process`, checked before parsing it. */
const CHILD_PROCESS_MARKER = "child_process";

/** Script kinds by extension, so `.tsx` and `.jsx` parse their JSX. */
const SCRIPT_KINDS = new Map([
  [".tsx", ts.ScriptKind.TSX],
  [".jsx", ts.ScriptKind.JSX],
  [".ts", ts.ScriptKind.TS],
  [".mts", ts.ScriptKind.TS],
  [".cts", ts.ScriptKind.TS],
]);

/**
 * Reads the text of a string literal or of a template literal without substitutions.
 * @param {ts.Node | undefined} node - Expression.
 * @returns {string | undefined} Text, or `undefined` for any other expression.
 */
function readStringValue(node) {
  return node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;
}

/**
 * Tells whether a module imports `child_process`, with `import` or `require`.
 * @param {ts.SourceFile} sourceFile - Parsed module.
 * @returns {boolean} Whether it imports it.
 */
function importsChildProcess(sourceFile) {
  let found = false;
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (found) {
      return;
    }
    const isImport = ts.isImportDeclaration(node) && CHILD_PROCESS_MODULES.has(readStringValue(node.moduleSpecifier) ?? "");
    const isRequire =
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      CHILD_PROCESS_MODULES.has(readStringValue(node.arguments[0]) ?? "");
    found = isImport || isRequire;
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/**
 * Names the `child_process` function a call invokes, by its name or as a property (`childProcess.spawnSync`).
 * @param {ts.CallExpression} call - Call expression.
 * @returns {string | undefined} Function name.
 */
function readCalleeName(call) {
  const { expression } = call;
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }
  return ts.isPropertyAccessExpression(expression) ? expression.name.text : undefined;
}

/**
 * Reads the words of the command a call launches.
 * @param {ts.CallExpression} call - Call expression.
 * @returns {string[] | undefined} Executable and arguments, or `undefined` when it is not a launch knip reads.
 */
function readLaunchedCommand(call) {
  const calleeName = readCalleeName(call);
  const [first, second] = call.arguments;
  if (calleeName !== undefined && COMMAND_METHODS.has(calleeName)) {
    return readStringValue(first)?.trim().split(WORD_SEPARATOR_PATTERN);
  }
  if (calleeName === undefined || !FILE_METHODS.has(calleeName)) {
    return undefined;
  }
  const executable = readStringValue(first);
  if (executable === undefined) {
    return undefined;
  }
  const launchArguments =
    second !== undefined && ts.isArrayLiteralExpression(second)
      ? second.elements.map((element) => readStringValue(element)).filter((value) => value !== undefined)
      : [];
  return [executable, ...launchArguments];
}

/**
 * Lists the commands a module launches through `node:child_process`. Commented-out calls, strings that are not
 * arguments of a launch and modules that do not import `child_process` launch nothing, as for knip.
 * @param {string} filePath - Path of the module, for its syntax.
 * @param {string} source - Module source.
 * @returns {string[][]} Words of each command: the executable and its arguments.
 */
export function listChildProcessCommands(filePath, source) {
  if (!source.includes(CHILD_PROCESS_MARKER)) {
    return [];
  }
  const scriptKind = SCRIPT_KINDS.get(path.extname(filePath)) ?? ts.ScriptKind.JS;
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, false, scriptKind);
  if (!importsChildProcess(sourceFile)) {
    return [];
  }
  /** @type {string[][]} */
  const commands = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const command = readLaunchedCommand(node);
      if (command !== undefined && command.length > 0) {
        commands.push(command);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return commands;
}
