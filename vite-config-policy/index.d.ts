import type { BoundaryOptions } from "../boundaries/index.js";
import type { ShadcnOptions, TailwindOptions } from "../vite-plus.js";

/** A narrow, justified waiver allowing an extra lint override entry to weaken or replace specific rules. */
export interface AllowedLintOverride {
  files: string[];
  excludeFiles?: string[];
  rules: string[];
  reason: string;
}

/** Policy options for a config file whose `lint` section must follow the shared baseline. */
export interface ViteConfigLintPolicy {
  tailwind?: false | TailwindOptions;
  shadcn?: false | ShadcnOptions;
  boundaries?: false | BoundaryOptions;
  allowOverrides?: AllowedLintOverride[];
}

/** Per-file policy for a Vite+ config relative to `root`. */
export interface ViteConfigEntryPolicy {
  fmt?: boolean;
  lint?: boolean | ViteConfigLintPolicy;
}

/** Options controlling which Vite+ config files are checked and how they are discovered and loaded. */
export interface ViteConfigPolicyOptions {
  /** Repository root. Defaults to the working directory. */
  root?: string;
  /**
   * Explicitly allowed Vite+ config files relative to `root` (POSIX `/` separators).
   * Defaults to `{ "vite.config.ts": { fmt: true, lint: true } }`.
   * For `"vite.config.ts"` or a single listed root config, `fmt` and `lint` default to `true`;
   * for other entries they default to `false` unless set.
   */
  configs?: Record<string, ViteConfigEntryPolicy>;
  /** Custom loader overriding `vite-plus`'s `resolveConfigFromFile` and the ESM import fallback. */
  loadConfig?: (filePath: string) => Promise<unknown>;
  /** Extra directory names or relative directory paths to skip when walking a non-Git root (or filtering files). */
  ignoreDirs?: string[];
}

/**
 * Checks a repository for Vite+ configuration drift: rejects standalone lint/format configs and unlisted alternate
 * `vite.config.*` files, ensures unlisted `vite.config.ts` files do not define `lint` or `fmt`, and validates each
 * configured file against the snapshotted shared `fmt` and `lint` baselines.
 */
export declare function checkViteConfigPolicy(
  options?: ViteConfigPolicyOptions
): Promise<{ configs: string[]; problems: string[] }>;

/**
 * Command line entry for a repository script: with no arguments, runs `checkViteConfigPolicy` and prints the result;
 * `--help` / `-h` prints usage. Returns the exit code: 0 on success or help, 1 on problems, 2 on unexpected arguments.
 */
export declare function runViteConfigPolicy(options?: ViteConfigPolicyOptions, argv?: string[]): Promise<number>;
