import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createKnipConfig, KNIP_DEFAULTS } from "../../src/knip/index.js";

/**
 * Resolves a fixture folder.
 * @param {string} name - Folder under `test/fixtures`.
 * @returns {string} Absolute path.
 */
function fixturePath(name) {
  return fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
}

/**
 * Creates a temporary project with the given files, runs a callback on it and removes it.
 * @param {Record<string, string>} files - Contents by path relative to the project.
 * @param {(projectDirectory: string) => void} check - Assertions on the project.
 */
function withProject(files, check) {
  const projectDirectory = mkdtempSync(path.join(tmpdir(), "golfo-knip-"));
  try {
    for (const [relativePath, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(projectDirectory, relativePath)), { recursive: true });
      writeFileSync(path.join(projectDirectory, relativePath), content);
    }
    check(projectDirectory);
  } finally {
    rmSync(projectDirectory, { recursive: true, force: true });
  }
}

/** Worker that imports a module of the Cloudflare Workers runtime. */
const WORKER_SOURCE = 'import { env } from "cloudflare:workers";\nexport default { fetch: () => new Response(env.NAME) };\n';

/** Module without imports. */
const EMPTY_MODULE = "export {};\n";

describe("createKnipConfig", () => {
  it("parte de los valores compartidos", () => {
    assert.deepEqual(createKnipConfig({}, { projectDirectory: fixturePath("knip-project") }), KNIP_DEFAULTS);
  });

  it("deja que el proyecto agregue y reemplace opciones", () => {
    const config = createKnipConfig(
      { ignoreDependencies: ["sharp"], ignoreExportsUsedInFile: false },
      { projectDirectory: fixturePath("knip-project") },
    );
    assert.deepEqual(config, { ...KNIP_DEFAULTS, ignoreExportsUsedInFile: false, ignoreDependencies: ["sharp"] });
  });

  it("acepta server-only sin declararlo en un proyecto de Next.js que lo importa", () => {
    const config = createKnipConfig({ ignoreDependencies: ["sharp"] }, { projectDirectory: fixturePath("next-project") });
    assert.deepEqual(config.ignoreDependencies, ["server-only", "sharp"]);
  });

  it("no los acepta fuera de Next.js", () => {
    assert.equal(createKnipConfig({}, { projectDirectory: fixturePath("knip-project") }).ignoreDependencies, undefined);
  });

  it("toma la config de @golfo/rp como entrada, porque golfo-rp lee sus exports", () => {
    const config = createKnipConfig({}, { projectDirectory: fixturePath("next-project") });
    assert.ok(config.entry?.includes("golfo-rp.config.mjs"));
  });

  it("toma como entrada los archivos que cargan otras herramientas, solo si existen", () => {
    const config = createKnipConfig({ entry: ["tests/runtime/*/index.ts"] }, { projectDirectory: fixturePath("next-project") });
    assert.deepEqual(config.entry, [
      "golfo-rp.config.mjs",
      "open-next.config.ts",
      ".golfo-rp/*.{js,cjs,mjs}",
      "scripts/**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}",
      ".dependency-cruiser.mjs",
      "tests/runtime/*/index.ts",
    ]);
    assert.equal(createKnipConfig({}, { projectDirectory: fixturePath("knip-project") }).entry, undefined);
  });

  it("no toma la config de una herramienta como entrada cuando el proyecto depende de ella: su plugin de knip la encuentra", () => {
    const projectDirectory = mkdtempSync(path.join(tmpdir(), "golfo-knip-"));
    try {
      writeFileSync(path.join(projectDirectory, "package.json"), JSON.stringify({ devDependencies: { stylelint: "1.0.0" } }));
      writeFileSync(path.join(projectDirectory, "stylelint.config.mjs"), "export default {};\n");
      writeFileSync(path.join(projectDirectory, ".dependency-cruiser.mjs"), "export default {};\n");
      assert.deepEqual(createKnipConfig({}, { projectDirectory }).entry, [".dependency-cruiser.mjs"]);
    } finally {
      rmSync(projectDirectory, { recursive: true, force: true });
    }
  });

  it("le pasa al plugin de Playwright todas sus configs, también las de otras suites", () => {
    const config = createKnipConfig({}, { projectDirectory: fixturePath("next-project") });
    assert.deepEqual(config.playwright, { config: ["playwright.ui.config.ts"] });
  });

  it("acepta los módulos del runtime de Cloudflare Workers en un proyecto de Workers que los importa", () => {
    withProject({ "package.json": "{}", "wrangler.jsonc": "{}", "src/index.ts": WORKER_SOURCE }, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreDependencies, ["cloudflare"]);
    });
    const viteProject = JSON.stringify({ devDependencies: { "@cloudflare/vite-plugin": "1.0.0" } });
    withProject({ "package.json": viteProject, "src/server.ts": WORKER_SOURCE }, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreDependencies, ["cloudflare"]);
    });
  });

  it("no acepta cloudflare fuera de Workers, si nada lo importa o si el proyecto declara el paquete cloudflare", () => {
    withProject({ "package.json": "{}", "src/index.ts": WORKER_SOURCE }, (projectDirectory) => {
      assert.equal(createKnipConfig({}, { projectDirectory }).ignoreDependencies, undefined);
    });
    withProject({ "package.json": "{}", "wrangler.jsonc": "{}", "src/index.ts": EMPTY_MODULE }, (projectDirectory) => {
      assert.equal(createKnipConfig({}, { projectDirectory }).ignoreDependencies, undefined);
    });
    const sdkProject = JSON.stringify({ dependencies: { cloudflare: "5.0.0" } });
    withProject({ "package.json": sdkProject, "wrangler.jsonc": "{}", "src/index.ts": WORKER_SOURCE }, (projectDirectory) => {
      assert.equal(createKnipConfig({}, { projectDirectory }).ignoreDependencies, undefined);
    });
  });

  it("acepta los subcomandos de Bun que knip no conoce, usados en scripts o workflows", () => {
    const manifest = JSON.stringify({ scripts: { format: "bun compile", check: "bun lint --type-aware && bun check" } });
    withProject({ "package.json": manifest }, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({ ignoreBinaries: ["deploy"] }, { projectDirectory }).ignoreBinaries, [
        "lint",
        "compile",
        "deploy",
      ]);
    });
    const workflow = "jobs:\n  lint:\n    steps:\n      - run: bun lint\n";
    withProject({ "package.json": "{}", ".github/workflows/ci.yml": workflow }, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreBinaries, ["lint"]);
    });
    const action = "runs:\n  using: composite\n  steps:\n    - run: bun compile x\n      shell: bash\n";
    withProject({ "package.json": "{}", ".github/actions/setup/action.yml": action }, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreBinaries, ["compile"]);
    });
    const quotedWorkflow = "jobs:\n  lint:\n    steps:\n      - run: \"bun lint\"\n      - run: 'bun compile'\n";
    withProject({ "package.json": "{}", ".github/workflows/ci.yml": quotedWorkflow }, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreBinaries, ["lint", "compile"]);
    });
  });

  it("acepta los subcomandos de Bun que el código lanza con spawn, que knip también lee", () => {
    const test = 'import { spawnSync } from "node:child_process";\nspawnSync("bun", ["lint", "-f", "json"]);\n';
    withProject({ "package.json": "{}", "scripts/lint-config.test.ts": test }, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreBinaries, ["lint"]);
    });
    const unrelated = 'import { spawnSync } from "node:child_process";\nspawnSync("bun", ["run", "lint"]);\n';
    withProject({ "package.json": "{}", "scripts/run.ts": unrelated }, (projectDirectory) => {
      assert.equal(createKnipConfig({}, { projectDirectory }).ignoreBinaries, undefined);
    });
  });

  it("no ignora un subcomando de Bun que es un script, que nadie corre o que solo empieza igual", () => {
    const manifest = JSON.stringify({ scripts: { lint: "eslint .", ci: "bun lint && bun lint:fix && bun check" } });
    withProject({ "package.json": manifest }, (projectDirectory) => {
      assert.equal(createKnipConfig({}, { projectDirectory }).ignoreBinaries, undefined);
    });
  });

  it("no reporta las partes sin uso de los componentes que copia el CLI de shadcn", () => {
    const shadcnConfig = JSON.stringify({ aliases: { components: "@/components", ui: "@/components/ui" } });
    withProject(
      { "package.json": "{}", "components.json": shadcnConfig, "src/components/ui/alert.tsx": EMPTY_MODULE },
      (projectDirectory) => {
        const config = createKnipConfig({ ignoreIssues: { "src/legacy/**": ["files"] } }, { projectDirectory });
        assert.deepEqual(config.ignoreIssues, {
          "src/components/ui/**": ["exports", "types"],
          "src/legacy/**": ["files"],
        });
      },
    );
    const nextShadcnConfig = JSON.stringify({ aliases: { components: "~/components" } });
    withProject(
      { "package.json": "{}", "components.json": nextShadcnConfig, "components/ui/button.tsx": EMPTY_MODULE },
      (projectDirectory) => {
        assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreIssues, { "components/ui/**": ["exports", "types"] });
      },
    );
  });

  it("resuelve el alias de shadcn con los paths de tsconfig.json, también con comentarios y alias propios", () => {
    const shadcnConfig = JSON.stringify({ aliases: { components: "@/components", ui: "@/components/ui" } });
    const rootAliasTsconfig = '{\n  // Next.js sin src\n  "compilerOptions": { "paths": { "@/*": ["./*"] } },\n}\n';
    withProject(
      {
        "package.json": "{}",
        "components.json": shadcnConfig,
        "tsconfig.json": rootAliasTsconfig,
        "components/ui/button.tsx": EMPTY_MODULE,
        "src/components/ui/legacy.tsx": EMPTY_MODULE,
      },
      (projectDirectory) => {
        assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreIssues, { "components/ui/**": ["exports", "types"] });
      },
    );
    const packageAliasConfig = JSON.stringify({ aliases: { components: "#ui/components", ui: "#ui/components/ui" } });
    const packageAliasTsconfig = JSON.stringify({ compilerOptions: { paths: { "#ui/*": ["./packages/ui/src/*"] } } });
    withProject(
      {
        "package.json": "{}",
        "components.json": packageAliasConfig,
        "tsconfig.json": packageAliasTsconfig,
        "packages/ui/src/components/ui/card.tsx": EMPTY_MODULE,
      },
      (projectDirectory) => {
        assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreIssues, {
          "packages/ui/src/components/ui/**": ["exports", "types"],
        });
      },
    );
  });

  it("elige el patrón de paths que elige TypeScript: el exacto y, si no, el de prefijo más largo", () => {
    const shadcnConfig = JSON.stringify({ aliases: { ui: "@/components/ui" } });
    const files = {
      "package.json": "{}",
      "components.json": shadcnConfig,
      "src/components/ui/legacy.tsx": EMPTY_MODULE,
      "ui-kit/button.tsx": EMPTY_MODULE,
      "packages/components/ui/card.tsx": EMPTY_MODULE,
    };
    const exactTsconfig = JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"], "@/components/ui": ["./ui-kit"] } } });
    withProject({ ...files, "tsconfig.json": exactTsconfig }, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreIssues, { "ui-kit/**": ["exports", "types"] });
    });
    const prefixTsconfig = JSON.stringify({
      compilerOptions: { paths: { "@/*": ["./src/*"], "@/components/*": ["./packages/components/*"] } },
    });
    withProject({ ...files, "tsconfig.json": prefixTsconfig }, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreIssues, {
        "packages/components/ui/**": ["exports", "types"],
      });
    });
  });

  it("acepta el archivo de un script que el código de una subcarpeta lanza, que knip resuelve desde esa carpeta", () => {
    const manifest = JSON.stringify({
      scripts: {
        deploy: "bun scripts/deploy-cloudflare.ts",
        "deploy:staging": "bun run deploy staging",
        seed: "bun --env-file=.env scripts/seed.ts",
      },
    });
    const files = {
      "package.json": manifest,
      "scripts/deploy-cloudflare.ts": EMPTY_MODULE,
      "scripts/seed.ts": EMPTY_MODULE,
      "scripts/deploy-cloudflare.test.ts":
        'import { spawnSync } from "node:child_process";\nspawnSync("bun", ["run", "deploy:staging", "--dry-run"]);\n',
      "tests/seed.test.ts": 'import { execSync } from "node:child_process";\nexecSync("pnpm seed --force");\n',
    };
    withProject(files, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({ ignoreUnresolved: ["legacy/x.ts"] }, { projectDirectory }).ignoreUnresolved, [
        "scripts/deploy-cloudflare.ts",
        "scripts/seed.ts",
        "legacy/x.ts",
      ]);
    });
  });

  it("no ignora archivos que knip no reporta: lanzados desde la raíz, sin argumentos, con node o que no existen", () => {
    const manifest = JSON.stringify({
      scripts: { deploy: "bun scripts/deploy.ts", seed: "node scripts/seed.mjs", gone: "bun scripts/gone.ts" },
    });
    const rootLauncher = 'import { spawnSync } from "node:child_process";\nspawnSync("bun", ["run", "deploy", "--dry-run"]);\n';
    const nestedLauncher = [
      'import { spawnSync } from "node:child_process";',
      'spawnSync("bun", ["run", "deploy"]);',
      'spawnSync("npm", ["run", "deploy", "--dry-run"]);',
      'spawnSync("bun", ["run", "seed", "--dry-run"]);',
      'spawnSync("bun", ["run", "gone", "--dry-run"]);',
      "",
    ].join("\n");
    const files = {
      "package.json": manifest,
      "scripts/deploy.ts": EMPTY_MODULE,
      "scripts/seed.mjs": EMPTY_MODULE,
      "launch.ts": rootLauncher,
      "tests/launch.test.ts": nestedLauncher,
    };
    withProject(files, (projectDirectory) => {
      assert.equal(createKnipConfig({}, { projectDirectory }).ignoreUnresolved, undefined);
    });
  });

  it("solo cuenta lanzamientos reales de child_process: no comentarios, datos sueltos ni Bun.spawn", () => {
    const manifest = JSON.stringify({ scripts: { deploy: "bun scripts/deploy.ts", run: "bun scripts/deploy.ts" } });
    const notLaunches = [
      'import { spawnSync } from "node:child_process";',
      '// spawnSync("bun", ["run", "deploy", "--dry-run"]);',
      'const commands = [["bun", ["run", "deploy", "--dry-run"]]];',
      'Bun.spawn(["bun", "run", "deploy", "--dry-run"]);',
      'spawnSync("bun", ["run", "deploy"]);',
      "export { commands };",
      "",
    ].join("\n");
    const withoutImport = 'spawnSync("bun", ["run", "deploy", "--dry-run"]);\nspawnSync("bun", ["lint"]);\n';
    const lintComment = 'import { spawnSync } from "node:child_process";\n// spawnSync("bun", ["lint"]);\n';
    const files = {
      "package.json": manifest,
      "scripts/deploy.ts": EMPTY_MODULE,
      "tests/deploy.test.ts": notLaunches,
      "tests/no-import.test.ts": withoutImport,
      "tests/lint.test.ts": lintComment,
    };
    withProject(files, (projectDirectory) => {
      const config = createKnipConfig({}, { projectDirectory });
      assert.equal(config.ignoreUnresolved, undefined);
      assert.equal(config.ignoreBinaries, undefined);
    });
    // knip's `argsAfter` finds a script called `run` at the subcommand and forwards the script name as an argument,
    // so `bun run run` expands the script and knip reports its file even without arguments.
    const scriptCalledRun = 'import { spawnSync } from "node:child_process";\nspawnSync("bun", ["run", "run"]);\n';
    withProject({ ...files, "tests/deploy.test.ts": scriptCalledRun }, (projectDirectory) => {
      assert.deepEqual(createKnipConfig({}, { projectDirectory }).ignoreUnresolved, ["scripts/deploy.ts"]);
    });
  });

  it("suma los tipos de issue que el proyecto ignora en la misma carpeta de componentes de shadcn", () => {
    const shadcnConfig = JSON.stringify({ aliases: { ui: "@/components/ui" } });
    withProject(
      { "package.json": "{}", "components.json": shadcnConfig, "src/components/ui/alert.tsx": EMPTY_MODULE },
      (projectDirectory) => {
        const config = createKnipConfig(
          { ignoreIssues: { "src/components/ui/**": ["enumMembers", "exports"] } },
          { projectDirectory },
        );
        assert.deepEqual(config.ignoreIssues, { "src/components/ui/**": ["exports", "types", "enumMembers"] });
      },
    );
  });

  it("sin components.json o sin la carpeta de componentes, no ignora exports", () => {
    withProject({ "package.json": "{}", "src/components/ui/alert.tsx": EMPTY_MODULE }, (projectDirectory) => {
      assert.equal(createKnipConfig({}, { projectDirectory }).ignoreIssues, undefined);
    });
    const shadcnConfig = JSON.stringify({ aliases: { ui: "@/components/ui" } });
    withProject({ "package.json": "{}", "components.json": shadcnConfig }, (projectDirectory) => {
      assert.equal(createKnipConfig({}, { projectDirectory }).ignoreIssues, undefined);
    });
  });
});
