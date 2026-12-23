import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createJscpdArguments, JSCPD_DEFAULTS } from "../../src/jscpd/index.js";

/**
 * Runs the real jscpd on two files that hold only the same block.
 * @param {number} lineCount - Lines of the block.
 * @returns {string} Its report.
 */
function detectRepeatedBlock(lineCount) {
  const folder = mkdtempSync(path.join(tmpdir(), "golfo-lint-jscpd-"));
  try {
    const block = Array.from({ length: lineCount }, (_, index) => `register("key-${index}", { id: ${index}, enabled: true, retries: [1, 2] });`);
    for (const name of ["first", "second"]) {
      writeFileSync(path.join(folder, `${name}.js`), [...block, ""].join("\n"));
    }
    const jscpd = fileURLToPath(new URL("../../node_modules/.bin/jscpd", import.meta.url));
    return spawnSync(jscpd, [...createJscpdArguments(), folder], { encoding: "utf8" }).stdout;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

describe("createJscpdArguments", () => {
  it("falla por encima del umbral de duplicación compartido", () => {
    const jscpdArguments = createJscpdArguments();
    assert.equal(jscpdArguments[jscpdArguments.indexOf("--threshold") + 1], String(JSCPD_DEFAULTS.threshold));
  });

  it("no pasa --exit-code, que haría fallar con cualquier clon aunque esté por debajo del umbral", () => {
    assert.equal(createJscpdArguments().includes("--exit-code"), false);
  });

  it("ignora las sentencias import, que no son código copiado", () => {
    const jscpdArguments = createJscpdArguments();
    const pattern = new RegExp(jscpdArguments[jscpdArguments.indexOf("--ignore-pattern") + 1].replace("(?m)", ""), "m");
    assert.match('import { a, b } from "./module";', pattern);
    assert.match('import type {\n  A,\n  B,\n} from "@/types";', pattern);
    assert.match('import "./side-effect.css";', pattern);
    assert.doesNotMatch("const imported = load(value);", pattern);
  });

  it("acepta valores propios del proyecto", () => {
    const jscpdArguments = createJscpdArguments({ minTokens: 80, reporters: ["console", "json"] });
    assert.equal(jscpdArguments[jscpdArguments.indexOf("--min-tokens") + 1], "80");
    assert.equal(jscpdArguments[jscpdArguments.indexOf("--reporters") + 1], "console,json");
  });

  it("cuenta como clon un bloque de 6 líneas y no uno de 5", () => {
    assert.match(detectRepeatedBlock(6), /Found 1 clone/u);
    assert.match(detectRepeatedBlock(5), /Found 0 clones/u);
  });
});
