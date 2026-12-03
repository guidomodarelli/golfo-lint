import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { REACT_DOCTOR_VERSION } from "../../src/cli/commands/code-analysis.js";
import { EXIT_CODE_SUCCESS } from "../../src/cli/constants.js";
import { runCli } from "../../src/cli/run-cli.js";
import { spawnTool } from "../../src/cli/spawn-tool.js";
import { GITLEAKS_CANDIDATES } from "../../src/secrets/gitleaks-tool.js";
import { findExternalCommand } from "../../src/shared/find-external-command.js";
import { ACTIONLINT_CANDIDATES } from "../../src/workflows/workflow-tools.js";

/** Characters of a GitHub personal access token after its `ghp_` prefix. */
const GITHUB_TOKEN_BODY_LENGTH = 36;

/**
 * Resolves a fixture folder.
 * @param {string} name - Folder under `test/fixtures`.
 * @returns {string} Absolute path.
 */
function fixturePath(name) {
  return fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
}

/**
 * Runs a subcommand on a folder without printing the tool's output.
 * @param {string} commandName - Subcommand.
 * @param {string} cwd - Folder to analyze.
 * @returns {Promise<{ exitCode: number; messages: string[] }>} Exit code and `golfo-lint` messages.
 */
async function runSilently(commandName, cwd) {
  /** @type {string[]} */
  const messages = [];
  /** @param {string} message */
  const collect = (message) => {
    messages.push(message);
  };
  const exitCode = await runCli([commandName], {
    cwd,
    log: collect,
    warn: collect,
    runTool: (invocation) => spawnTool({ ...invocation, stdio: "ignore" }),
  });
  return { exitCode, messages };
}

/**
 * Builds a GitHub token that looks real, at runtime, so no secret-looking string is committed.
 * @returns {string} Fake token.
 */
function createFakeGithubToken() {
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const body = [...randomBytes(GITHUB_TOKEN_BODY_LENGTH)].map((byte) => alphabet[byte % alphabet.length]).join("");
  return `ghp_${body}`;
}

/** Temporary folders created by the tests, removed at the end. */
const temporaryFolders = /** @type {string[]} */ ([]);

/**
 * Creates an empty temporary folder.
 * @returns {string} Its path.
 */
function createTemporaryFolder() {
  const folder = mkdtempSync(path.join(tmpdir(), "golfo-lint-"));
  temporaryFolders.push(folder);
  return folder;
}

/** Files of the published `@golfo/lint/react-scan` entry, copied into the `node_modules` of test projects. */
const REACT_SCAN_HELPER_FILES = ["src/react-scan/index.js", "src/react-scan/index.d.ts"];

/**
 * Creates a project whose `src/main.js` imports installed packages: a `dev-tool` package, and `@golfo/lint` with its
 * real manifest and `react-scan` entry, so dependency-cruiser resolves them as in an app.
 * @param {Record<string, unknown>} manifest - Fields of the project's `package.json`, such as `devDependencies`.
 * @param {string} mainSource - Content of `src/main.js`.
 * @returns {string} Project folder.
 */
function createProjectWithPackages(manifest, mainSource) {
  const folder = createTemporaryFolder();
  const golfoLintFolder = path.join(folder, "node_modules/@golfo/lint");
  const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
  for (const relativePath of ["package.json", ...REACT_SCAN_HELPER_FILES]) {
    mkdirSync(path.dirname(path.join(golfoLintFolder, relativePath)), { recursive: true });
    writeFileSync(path.join(golfoLintFolder, relativePath), readFileSync(path.join(packageRoot, relativePath)));
  }
  mkdirSync(path.join(folder, "node_modules/dev-tool"), { recursive: true });
  writeFileSync(path.join(folder, "node_modules/dev-tool/package.json"), JSON.stringify({ name: "dev-tool", main: "index.js" }));
  writeFileSync(path.join(folder, "node_modules/dev-tool/index.js"), "export {};\n");
  mkdirSync(path.join(folder, "src"));
  writeFileSync(path.join(folder, "src/main.js"), mainSource);
  writeFileSync(path.join(folder, "package.json"), JSON.stringify({ name: "app", type: "module", ...manifest }));
  return folder;
}

/**
 * Creates a temporary project with the given files.
 * @param {Record<string, string>} files - Contents by path relative to the project.
 * @param {string} [folderName] - Name of the project folder inside the temporary folder.
 * @returns {string} Project folder.
 */
function createProjectWithFiles(files, folderName = "app") {
  const folder = path.join(createTemporaryFolder(), folderName);
  for (const [relativePath, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, relativePath)), { recursive: true });
    writeFileSync(path.join(folder, relativePath), content);
  }
  return folder;
}

/**
 * A TanStack Start app as the template creates it: TanStack Router's generated route tree, which imports the router's
 * type back, a Cloudflare Workers entry, the components the shadcn CLI copies and Bun subcommands in the scripts.
 */
const TANSTACK_WORKERS_PROJECT = {
  "package.json": JSON.stringify({
    name: "app",
    type: "module",
    scripts: { check: "bun lint --type-aware && bun check", format: "bun fmt" },
  }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { module: "esnext", moduleResolution: "bundler", allowImportingTsExtensions: true, noEmit: true } }),
  "wrangler.jsonc": JSON.stringify({ main: "src/index.ts" }),
  "components.json": JSON.stringify({ aliases: { components: "@/components", ui: "@/components/ui" } }),
  "src/index.ts": [
    'import { env } from "cloudflare:workers";',
    'import { Alert } from "./components/ui/alert.ts";',
    'import { getRouter } from "./router.ts";',
    "export default { fetch: () => [env, Alert, getRouter] };",
    "",
  ].join("\n"),
  "src/components/ui/alert.ts": "export function Alert() {}\nexport function AlertTitle() {}\n",
  "src/router.ts": 'import { routeTree } from "./routeTree.gen.ts";\nexport function getRouter() {\n  return routeTree;\n}\n',
  "src/routeTree.gen.ts": 'import type { getRouter } from "./router.ts";\nexport const routeTree = { id: "root" };\ndeclare module "@tanstack/react-start" {\n  interface Register {\n    router: ReturnType<typeof getRouter>;\n  }\n}\n',
};

after(() => {
  for (const folder of temporaryFolders) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe("golfo-lint architecture", () => {
  it("detecta ciclos con la configuración compartida", async () => {
    const { exitCode } = await runSilently("architecture", fixturePath("cycle"));
    assert.notEqual(exitCode, EXIT_CODE_SUCCESS);
  });

  it("detecta que domain importa infrastructure con las reglas hexagonales", async () => {
    const { exitCode } = await runSilently("architecture", fixturePath("architecture"));
    assert.notEqual(exitCode, EXIT_CODE_SUCCESS);
  });

  it("no analiza los módulos generados, como el árbol de rutas de TanStack Router que importa el tipo del router", async () => {
    const { exitCode } = await runSilently("architecture", createProjectWithFiles(TANSTACK_WORKERS_PROJECT));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
  });

  it("pasa cuando las dependencias respetan las reglas", async () => {
    const { exitCode } = await runSilently("architecture", fixturePath("knip-project"));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
  });

  it("detecta código de producción que importa una devDependency", async () => {
    const project = createProjectWithPackages({ devDependencies: { "dev-tool": "1.0.0" } }, 'import "dev-tool";\n');
    const { exitCode } = await runSilently("architecture", project);
    assert.notEqual(exitCode, EXIT_CODE_SUCCESS);
  });

  it("deja los paquetes que no están en package.json a golfo-lint unused, que los reporta", async () => {
    const project = createProjectWithPackages({}, 'import "dev-tool";\n');
    assert.equal((await runSilently("architecture", project)).exitCode, EXIT_CODE_SUCCESS);
    assert.notEqual((await runSilently("unused", project)).exitCode, EXIT_CODE_SUCCESS);
  });

  it("hace que dependency-cruiser use el TypeScript de golfo-lint aunque el proyecto tenga TypeScript 7", () => {
    // A project with TypeScript 7 and dependency-cruiser installed next to it, as pnpm and npm leave them.
    const project = createTemporaryFolder();
    const typescriptFolder = path.join(project, "node_modules/typescript");
    mkdirSync(typescriptFolder, { recursive: true });
    writeFileSync(path.join(typescriptFolder, "package.json"), JSON.stringify({ name: "typescript", version: "7.0.2", main: "index.js" }));
    writeFileSync(path.join(typescriptFolder, "index.js"), 'module.exports = { version: "7.0.2" };\n');
    const cruiserFolder = path.join(project, "node_modules/dependency-cruiser");
    mkdirSync(cruiserFolder, { recursive: true });
    writeFileSync(path.join(cruiserFolder, "package.json"), JSON.stringify({ name: "dependency-cruiser", type: "module" }));
    writeFileSync(
      path.join(cruiserFolder, "probe.js"),
      'import { createRequire } from "node:module";\nimport typescript from "typescript";\n' +
        'const manifest = createRequire(import.meta.url)("typescript/package.json");\n' +
        'console.log([typescript.version, manifest.version].join(" "));\n',
    );
    const hookUrl = new URL("../../src/dependency-cruiser/typescript-resolution-hook.js", import.meta.url).href;
    const output = execFileSync(process.execPath, ["--import", hookUrl, path.join(cruiserFolder, "probe.js")], {
      encoding: "utf8",
    });
    const golfoTypescriptVersion = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
      .dependencies.typescript;
    assert.equal(output.trim(), `${golfoTypescriptVersion} ${golfoTypescriptVersion}`);
  });

  it("deja que el código de la app importe @golfo/lint/react-scan, aunque sea una devDependency", async () => {
    const project = createProjectWithPackages(
      { devDependencies: { "@golfo/lint": "0.0.0", "dev-tool": "1.0.0" } },
      'import { startReactScan } from "@golfo/lint/react-scan";\n\nstartReactScan();\n',
    );
    const { exitCode } = await runSilently("architecture", project);
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
  });
});

describe("golfo-lint react", () => {
  it("sugiere instalar la misma versión de react-doctor con la que se testea", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    assert.equal(manifest.devDependencies["react-doctor"], REACT_DOCTOR_VERSION);
    assert.equal(manifest.peerDependenciesMeta["react-doctor"].optional, true);
  });

  it("detecta estado derivado e índices como key, aunque sean advertencias", async () => {
    const { exitCode } = await runSilently("react", fixturePath("react-project"));
    assert.notEqual(exitCode, EXIT_CODE_SUCCESS);
  });

  it("no aplica a proyectos sin React", async () => {
    const { exitCode, messages } = await runSilently("react", fixturePath("cycle"));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
    assert.match(messages[0], /no aplica \(el proyecto no depende de react\)/);
  });
});

describe("golfo-lint unused", () => {
  it("acepta los módulos de Cloudflare Workers, los subcomandos de Bun y las partes sin uso de los componentes de shadcn", async () => {
    const { exitCode } = await runSilently("unused", createProjectWithFiles(TANSTACK_WORKERS_PROJECT));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
  });

  it("sigue reportando los exports sin uso fuera de los componentes de shadcn", async () => {
    const project = createProjectWithFiles({
      ...TANSTACK_WORKERS_PROJECT,
      "src/router.ts": `${TANSTACK_WORKERS_PROJECT["src/router.ts"]}export const forgotten = 1;\n`,
    });
    assert.notEqual((await runSilently("unused", project)).exitCode, EXIT_CODE_SUCCESS);
  });

  it("no reporta como import sin resolver el archivo de un script que un test de una subcarpeta lanza", async () => {
    const project = createProjectWithFiles({
      "package.json": JSON.stringify({
        name: "app",
        type: "module",
        scripts: { deploy: "bun scripts/deploy.ts", "deploy:staging": "bun run deploy staging" },
      }),
      "scripts/deploy.ts": "export const target = process.argv[2];\n",
      "scripts/deploy.test.ts":
        'import { spawnSync } from "node:child_process";\nspawnSync("bun", ["run", "deploy:staging", "--dry-run"]);\n',
    });
    assert.equal((await runSilently("unused", project)).exitCode, EXIT_CODE_SUCCESS);
  });
});

describe("golfo-lint styles", () => {
  it("detecta propiedades desconocidas, ids e !important en SCSS", async () => {
    const { exitCode } = await runSilently("styles", fixturePath("styles"));
    assert.notEqual(exitCode, EXIT_CODE_SUCCESS);
  });

  it("acepta Tailwind, :global de CSS Modules y selectores de documento en estilos globales", async () => {
    const { exitCode } = await runSilently("styles", fixturePath("styles-valid"));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
  });

  it("con solo opciones, como --quiet, sigue analizando los estilos del proyecto", async () => {
    const exitCode = await runCli(["styles", "--quiet"], {
      cwd: fixturePath("styles-valid"),
      log: () => {},
      warn: () => {},
      runTool: (invocation) => spawnTool({ ...invocation, stdio: "ignore" }),
    });
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
  });

  it("sin config propia, no analiza la salida del build aunque la carpeta del proyecto tenga caracteres de glob", async () => {
    const project = createProjectWithFiles(
      { "package.json": "{}", "src/app.css": ".app { color: red; }\n", "dist/assets/app.css": ".a { colr: red; }\n" },
      "proyecto (copia) [1]",
    );
    assert.equal((await runSilently("styles", project)).exitCode, EXIT_CODE_SUCCESS);
    writeFileSync(path.join(project, "src/app.css"), ".app { colr: red; }\n");
    assert.notEqual((await runSilently("styles", project)).exitCode, EXIT_CODE_SUCCESS);
  });

  it("pasa cuando no hay archivos de estilos", async () => {
    const { exitCode } = await runSilently("styles", fixturePath("cycle"));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
  });
});

describe("golfo-lint package", () => {
  it("detecta exports que apuntan a archivos inexistentes", async () => {
    const { exitCode } = await runSilently("package", fixturePath("broken-package"));
    assert.notEqual(exitCode, EXIT_CODE_SUCCESS);
  });

  it("no aplica a paquetes privados", async () => {
    const { exitCode, messages } = await runSilently("package", fixturePath("cycle"));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
    assert.match(messages[0], /no aplica \(el paquete es privado/);
  });
});

describe("golfo-lint monorepo", () => {
  it("detecta versiones distintas de una dependencia entre workspaces", async () => {
    const { exitCode } = await runSilently("monorepo", fixturePath("monorepo"));
    assert.notEqual(exitCode, EXIT_CODE_SUCCESS);
  });

  it("no aplica cuando pnpm-workspace.yaml solo tiene configuración", async () => {
    const { exitCode, messages } = await runSilently("monorepo", fixturePath("settings-only-workspace"));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
    assert.match(messages[0], /no aplica \(no declara workspaces\)/);
  });

  it("no aplica a proyectos sin workspaces", async () => {
    const { exitCode, messages } = await runSilently("monorepo", fixturePath("cycle"));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
    assert.match(messages[0], /no aplica \(no declara workspaces\)/);
  });
});

describe("golfo-lint workflows", { skip: findExternalCommand(ACTIONLINT_CANDIDATES) === undefined && "uv no está disponible" }, () => {
  it("detecta workflows inválidos o inseguros", async () => {
    const { exitCode } = await runSilently("workflows", fixturePath("workflows"));
    assert.notEqual(exitCode, EXIT_CODE_SUCCESS);
  });

  it("entiende los pasos en segundo plano de GitHub Actions (background, wait, parallel)", async () => {
    const { exitCode } = await runSilently("workflows", fixturePath("workflows-background"));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
  });

  it("reporta errores dentro de un grupo parallel en la línea y columna originales", async () => {
    const { exitCode, messages } = await runSilently("workflows", fixturePath("workflows-background-broken"));
    assert.notEqual(exitCode, EXIT_CODE_SUCCESS);
    assert.ok(
      messages.some((message) => message.includes(".github/workflows/ci.yml:11:28:") && message.includes("unknown")),
      messages.join("\n"),
    );
  });

  it("no aplica sin .github/workflows", async () => {
    const { exitCode, messages } = await runSilently("workflows", fixturePath("cycle"));
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
    assert.match(messages[0], /no aplica/);
  });
});

describe("golfo-lint secrets", { skip: findExternalCommand(GITLEAKS_CANDIDATES) === undefined && "gitleaks no está instalado" }, () => {
  it("detecta un token en un archivo", async () => {
    const folder = createTemporaryFolder();
    writeFileSync(path.join(folder, "config.js"), `export const token = "${createFakeGithubToken()}";\n`);
    const { exitCode } = await runSilently("secrets", folder);
    assert.notEqual(exitCode, EXIT_CODE_SUCCESS);
  });

  it("en tests no reporta claves genéricas de prueba, pero sí tokens de proveedores", async () => {
    const folder = createTemporaryFolder();
    const testsFolder = path.join(folder, "tests");
    mkdirSync(testsFolder);
    const placeholderKey = createFakeGithubToken().slice("ghp_".length);
    writeFileSync(path.join(testsFolder, "client.test.js"), `const API_KEY = "${placeholderKey}";\n`);
    assert.equal((await runSilently("secrets", folder)).exitCode, EXIT_CODE_SUCCESS);

    writeFileSync(path.join(testsFolder, "token.test.js"), `const token = "${createFakeGithubToken()}";\n`);
    assert.notEqual((await runSilently("secrets", folder)).exitCode, EXIT_CODE_SUCCESS);
  });

  it("no reporta los hashes de .golfo/skill-coverage, pero sí un token en esos archivos", async () => {
    const folder = createTemporaryFolder();
    const recordsFolder = path.join(folder, ".golfo/skill-coverage/records");
    mkdirSync(recordsFolder, { recursive: true });
    // Keys that look like `generic-api-key` and `linkedin-client-secret`; built at run time, so this file itself does
    // not trip gitleaks.
    const linkedKey = ["src/prices.ts#hasLinked", "Invitations"].join("");
    const hashes = { "src/auth.ts#REAUTHENTICATION_TOKEN.kind": "d1a313968195f0da", [linkedKey]: "529b9e9bc654142a" };
    writeFileSync(path.join(recordsFolder, "auth.json"), JSON.stringify({ hashes }, null, 2));
    assert.equal((await runSilently("secrets", folder)).exitCode, EXIT_CODE_SUCCESS);

    writeFileSync(path.join(recordsFolder, "leak.json"), JSON.stringify({ token: createFakeGithubToken() }));
    assert.notEqual((await runSilently("secrets", folder)).exitCode, EXIT_CODE_SUCCESS);
  });

  it("pasa cuando no hay secretos", async () => {
    const folder = createTemporaryFolder();
    writeFileSync(path.join(folder, "config.js"), 'export const greeting = "hola";\n');
    const { exitCode } = await runSilently("secrets", folder);
    assert.equal(exitCode, EXIT_CODE_SUCCESS);
  });
});
