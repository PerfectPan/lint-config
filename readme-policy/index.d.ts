export interface ReadmeSectionSpec {
  readonly en: string;
  readonly zhCN: string;
  readonly required: boolean;
}

export interface ReadmeExtraSection {
  /** Exact English `##` heading text. */
  readonly en: string;
  /** Expected Simplified Chinese `##` heading text when `translation` is checked. */
  readonly zhCN?: string;
  /** Standard or earlier extra `en` heading after which this section may appear, or `"start"` to place it first. */
  readonly after: string;
  /** Non-empty justification for keeping a top-level `##` section instead of a `###` subsection under `## Usage`. */
  readonly reason: string;
}

export interface ReadmePolicyOptions {
  /** Repository root. Defaults to the working directory. */
  root?: string;
  /** English README path relative to `root` (`/` separators). Defaults to `"README.md"`. */
  readme?: string;
  /**
   * Simplified Chinese README path relative to `root` (`/` separators), or `false` to skip checking it.
   * Defaults to `"README.zh-CN.md"` (checked when present on disk; skipped when absent unless `requireTranslation` is `true`).
   */
  translation?: string | false;
  /** Report an error when `translation` does not exist on disk. Defaults to `false`. */
  requireTranslation?: boolean;
  /**
   * Override which section `en` titles are required. Defaults to `["Contributing", "License"]`.
   * Every entry must match an active section's `en` title.
   */
  requiredSections?: readonly string[];
  /** Narrow, justified waivers allowing extra project-specific top-level `##` sections at fixed positions. */
  allowExtraSections?: readonly ReadmeExtraSection[];
}

export declare const README_SECTIONS: readonly ReadmeSectionSpec[];

export declare function checkReadmePolicy(options?: ReadmePolicyOptions): {
  files: string[];
  problems: string[];
};

/**
 * CLI entry for repository check scripts and direct `node` execution (`[--root <dir>] [--readme <path>] [--translation <path> | --no-translation] [--require-translation] [--help]`).
 * Returns 0 when all checks pass, 1 when problems are reported, and 2 on invalid CLI flags or options.
 */
export declare function runReadmePolicy(options?: ReadmePolicyOptions, argv?: string[]): number;
