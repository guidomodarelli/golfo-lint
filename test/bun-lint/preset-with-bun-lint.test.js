import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const PACKAGE_DIRECTORY = fileURLToPath(new URL("../../", import.meta.url));

/** Inside the package, so the config resolves the preset's dependencies. */
const projectDirectory = mkdtempSync(path.join(PACKAGE_DIRECTORY, "test", "fixtures", "bun-lint-"));

after(() => {
  rmSync(projectDirectory, { recursive: true, force: true });
});

/**
 * Code the typed rules inspect: a class instance, a destructured parameter with its type, and a floating promise that
 * must be reported, so a run that skips the typed rules does not pass.
 */
const TYPED_SOURCE = `export class Store {
  readonly items = new Map<string, number>();
}
export const store: Store = new Store();
export function readSize({ size }: { size: number }): number {
  return size;
}
export function save(request: Promise<void>): void {
  request;
}
`;

const CONFIG = `import { createEslintConfig } from "../../../src/eslint/index.js";
export default createEslintConfig({ tsconfigRootDir: import.meta.dirname, linter: "bun", react: true });
`;

describe("preset con bun lint", () => {
  it("no prende ninguna regla que bun lint no pueda correr", () => {
    writeFileSync(path.join(projectDirectory, "eslint.config.js"), CONFIG);
    writeFileSync(path.join(projectDirectory, "save.ts"), TYPED_SOURCE);
    writeFileSync(
      path.join(projectDirectory, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["*.ts"] }),
    );
    const { status, stdout, stderr } = spawnSync(
      "bun",
      ["lint", "--no-script", "--type-aware", "--config", "eslint.config.js", "--format", "unix", "save.ts"],
      { cwd: projectDirectory, encoding: "utf8" },
    );
    assert.doesNotMatch(stderr, /rules? did not run/u);
    assert.match(stdout, /no-floating-promises/u);
    assert.equal(status, 1, stderr);
  });
});
