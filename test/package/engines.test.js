import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import semver from "semver";

/**
 * Reads a package manifest.
 * @param {string} relativePath - Path from the package root.
 * @returns {{ engines?: { node?: string }; dependencies?: Record<string, string> }} The manifest.
 */
function readManifest(relativePath) {
  return JSON.parse(readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8"));
}

describe("engines del paquete", () => {
  it("solo promete versiones de Node que aceptan todas sus dependencias", () => {
    const { engines, dependencies = {} } = readManifest("package.json");
    const supportedRange = engines?.node ?? "*";
    const incompatible = Object.keys(dependencies).flatMap((name) => {
      const manifestPath = `node_modules/${name}/package.json`;
      assert.ok(existsSync(new URL(`../../${manifestPath}`, import.meta.url)), `falta instalar ${name}`);
      const requiredRange = readManifest(manifestPath).engines?.node ?? "*";
      return semver.subset(supportedRange, requiredRange) ? [] : [`${name} pide ${requiredRange}`];
    });
    assert.deepEqual(incompatible, []);
  });
});
