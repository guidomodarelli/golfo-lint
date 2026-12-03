/**
 * @module stylelint/default.config Config `golfo-lint styles` uses when the project has no Stylelint config. It lives
 * inside `node_modules`, so the folders it skips (`dist`, `build`...) are anchored to the project being analyzed, the
 * folder Stylelint runs in, and not to this file's folder.
 */
import process from "node:process";
import { createStylelintConfig } from "./create-stylelint-config.js";

export default createStylelintConfig({ projectDirectory: process.cwd() });
