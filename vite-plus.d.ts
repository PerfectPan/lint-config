import type { OxlintConfig } from "vite-plus/lint";

import type { BoundaryOptions } from "./boundaries/index.js";

// Structural literal types instead of importing OxlintConfig/OxfmtConfig: the config objects then
// stay assignable across vite-plus, oxlint and oxfmt versions whose type definitions differ.
// Keep in sync with oxlint.json and oxfmt.json. defineLint uses the consumer's own vite-plus types, which are the
// ones its defineConfig checks against.

export declare const lint: {
  plugins: Array<"import" | "node" | "oxc" | "promise" | "typescript" | "unicorn" | "vitest">;
  jsPlugins: string[];
  categories: { correctness: "error" };
  options: {
    denyWarnings: boolean;
    reportUnusedDisableDirectives: "error";
    typeAware: boolean;
    typeCheck: boolean;
  };
  rules: {
    complexity: ["error", { max: number; variant: "modified" }];
    curly: ["error", "all"];
    "lint-config/no-conditional-undefined-spread": "error";
    "max-depth": ["error", { max: number }];
    "max-lines": ["error", { max: number; skipBlankLines: boolean; skipComments: boolean }];
    "max-lines-per-function": ["error", { max: number; skipBlankLines: boolean; skipComments: boolean }];
    "no-unsafe-optional-chaining": "error";
    "no-unsafe-type-assertion": "error";
    "no-unnecessary-condition": ["error", { allowConstantLoopConditions: "always" }];
    "no-unused-vars": "error";
    "no-use-before-define": ["error", { functions: boolean }];
    "promise/valid-params": "off";
    "unicorn/filename-case": ["error", { case: "kebabCase"; ignore: string[] }];
    "vitest/no-conditional-expect": "off";
  };
  overrides: Array<{
    files: string[];
    excludeFiles?: string[];
    plugins?: Array<"react">;
    rules: Record<string, "error" | "off">;
  }>;
};

export declare const fmt: {
  printWidth: number;
  sortPackageJson: boolean;
  trailingComma: "none";
  ignorePatterns: string[];
};

/** Tailwind CSS v4 checks; needs eslint-plugin-better-tailwindcss. One entry per stylesheet. */
export interface TailwindOptions {
  /** `entryPoint` is the absolute path of the stylesheet that imports Tailwind; `files` are checked against it. */
  stylesheets: Array<{ entryPoint: string; files: string[]; excludeFiles?: string[] }>;
  /** Report arbitrary values with a literal colour or length. Defaults to true. */
  literalValues?: boolean;
}

/** shadcn/ui checks. `ui` lists the component files; `elements` may only be rendered there. */
export interface ShadcnOptions {
  ui: string[];
  elements: string[];
}

/**
 * The shared lint config merged with the repository's: `categories`, `options` and `rules` merge key by key,
 * `plugins` and `jsPlugins` are added, and `overrides` apply after the shared ones and front-end opt-in checks.
 * `boundaries` overrides apply last so local overrides cannot weaken them. `tailwind`, `shadcn` and `boundaries`
 * are off unless given.
 */
export declare function defineLint(
  config?: OxlintConfig & {
    tailwind?: false | TailwindOptions;
    shadcn?: false | ShadcnOptions;
    boundaries?: false | BoundaryOptions;
  }
): OxlintConfig;
