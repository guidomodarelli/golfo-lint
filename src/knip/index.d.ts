/** knip config; see https://knip.dev/reference/configuration. */
export interface KnipConfig {
  ignoreExportsUsedInFile?: Record<string, boolean> | boolean;
  ignore?: string[];
  ignoreDependencies?: string[];
  ignoreBinaries?: string[];
  ignoreUnresolved?: string[];
  entry?: string[];
  project?: string[];
  ignoreIssues?: Record<string, string[]>;
  [option: string]: unknown;
}

export const KNIP_DEFAULTS: KnipConfig;

/**
 * Builds a knip config from the shared defaults, to export from `knip.config.js`. In a Next.js project it also
 * accepts `server-only` and `client-only`, which Next.js resolves without installing them; in a Cloudflare Workers
 * project, the runtime modules (`cloudflare:workers`). It accepts the Bun subcommands knip does not know (`bun lint`,
 * `bun fmt`) and the unused parts of the components the shadcn CLI copies (`components.json`).
 */
export function createKnipConfig(overrides?: KnipConfig, options?: { projectDirectory?: string }): KnipConfig;
