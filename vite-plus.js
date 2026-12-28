import { fileURLToPath } from "node:url";

import { boundaryLint } from "./boundaries/lint/generate.js";
import fmtConfig from "./oxfmt.json" with { type: "json" };
import lintConfig from "./oxlint.json" with { type: "json" };
import { shadcnOverrides } from "./shadcn/index.js";
import { tailwindOverrides, tailwindPlugins } from "./tailwind/index.js";

// Resolve relative jsPlugins paths against this package so consumers spreading `lint` or calling `defineLint`
// (including workspace roots without @perfectpan/lint-config in their own node_modules) still locate the plugin.
function resolveJsPlugin(entry) {
  if (typeof entry === "string") {
    return entry.startsWith(".") ? fileURLToPath(new URL(entry, import.meta.url)) : entry;
  }
  return entry.specifier.startsWith(".")
    ? { ...entry, specifier: fileURLToPath(new URL(entry.specifier, import.meta.url)) }
    : entry;
}

// The JSON files are the single source; `$schema` is only meaningful to editors reading the JSON.
const { $schema: _lintSchema, jsPlugins: rawJsPlugins, ...lintRest } = lintConfig;
const lint = {
  ...lintRest,
  jsPlugins: rawJsPlugins.map(resolveJsPlugin)
};
const { $schema: _fmtSchema, ...fmt } = fmtConfig;

// Merges the repository's config into the shared one: object keys merge key by key, plugins are added, and overrides
// apply in a fixed order (shared, opt-in front-end checks, the repository's own, then boundaries last so no later
// override weakens the generated boundary rules).
function defineLint({ tailwind = false, shadcn = false, boundaries = false, ...local } = {}) {
  const { plugins = [], categories, options, rules = {}, jsPlugins = [], settings, overrides = [], ...rest } = local;
  const boundary = boundaries ? boundaryLint(boundaries) : undefined;
  return {
    ...lint,
    ...rest,
    plugins: [...new Set([...lint.plugins, ...plugins])],
    categories: { ...lint.categories, ...categories },
    options: { ...lint.options, ...options },
    rules: { ...lint.rules, ...rules },
    ...(settings || boundary ? { settings: { ...settings, ...boundary?.settings } } : {}),
    jsPlugins: [
      ...lint.jsPlugins,
      ...(tailwind ? tailwindPlugins : []),
      ...(jsPlugins ?? []),
      ...(boundary ? boundary.jsPlugins : [])
    ],
    overrides: [
      ...lint.overrides,
      ...(tailwind ? tailwindOverrides(tailwind) : []),
      ...(shadcn ? shadcnOverrides(shadcn, rules["no-restricted-imports"]) : []),
      ...overrides,
      ...(boundary ? boundary.overrides : [])
    ]
  };
}

export { defineLint, fmt, lint };
