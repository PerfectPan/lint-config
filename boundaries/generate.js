import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { ADDITIONAL_DEPENDENCY_NODES } from "./dependency-nodes.js";
import { policiesOfPackage } from "./policies.js";
import { buildRuleOverrides, dependencyOverride } from "./rules.js";
import { buildScopes, elementsOf, entryFilesOf, filesOf, joinPosix, pkgDir } from "./scopes.js";

// Resolve optional peers from the consumer root first (needed under workspace links where this package sits outside
// the consumer's node_modules), then fall back to this package's module graph for pnpm peer-resolved installs.
function resolvePlugin(manifestRoot, specifier) {
  const manifestUrl = pathToFileURL(join(manifestRoot, "package.json")).href;
  try {
    return createRequire(manifestUrl).resolve(specifier);
  } catch {
    return createRequire(import.meta.url).resolve(specifier);
  }
}

function tsconfigProjects(manifest) {
  const existing = Object.values(manifest.packages)
    .map((pkg) => joinPosix(pkgDir(pkg.folder), "tsconfig.json"))
    .filter((relPath) => existsSync(join(manifest.root, relPath)));
  if (existing.length > 0) {
    return [...new Set(existing)];
  }
  return existsSync(join(manifest.root, "tsconfig.json")) ? ["tsconfig.json"] : [];
}

/** Generate `jsPlugins`, `settings` and `overrides` for `defineLint({ boundaries: manifest })`. */
export function boundaryLint(manifest) {
  const scopes = buildScopes(manifest);
  const packageNames = Object.keys(manifest.packages);
  const entryFiles = entryFilesOf(manifest);
  const policies = packageNames.flatMap((pkgName) => policiesOfPackage(manifest, scopes, pkgName));
  const projects = tsconfigProjects(manifest);

  return {
    jsPlugins: [
      { name: "boundaries", specifier: resolvePlugin(manifest.root, "eslint-plugin-boundaries") },
      { name: "eslint-js", specifier: resolvePlugin(manifest.root, "oxlint-plugin-eslint") }
    ],
    settings: {
      "boundaries/root-path": manifest.root,
      "boundaries/elements": elementsOf(scopes),
      "boundaries/files": filesOf(scopes, entryFiles),
      "boundaries/flag-as-external": { customSourcePatterns: packageNames.flatMap((name) => [name, `${name}/**`]) },
      "boundaries/dependency-nodes": ["require", "dynamic-import"],
      "boundaries/additional-dependency-nodes": ADDITIONAL_DEPENDENCY_NODES,
      "boundaries/legacy-templates": false,
      "import/resolver": {
        typescript: {
          alwaysTryTypes: true,
          ...(projects.length > 0 ? { project: projects } : {})
        }
      }
    },
    overrides: [dependencyOverride(manifest, scopes, policies), ...buildRuleOverrides(manifest, scopes)]
  };
}

/**
 * Returns the parts of the generated boundary rules (`jsPlugins`, `settings`, `overrides`) that a resolved lint
 * config lacks or places before another override.
 */
export function missingBoundaryRules(lintConfig, manifest) {
  const expected = boundaryLint(manifest);
  const has = (own, items) =>
    items.every((item) => own?.some((candidate) => isDeepStrictEqual(candidate, item)) === true);
  const settings = Object.fromEntries(
    Object.entries(lintConfig?.settings ?? {}).filter(
      ([key]) => key.startsWith("boundaries/") || Object.hasOwn(expected.settings, key)
    )
  );
  return [
    ...(has(lintConfig?.jsPlugins, expected.jsPlugins) ? [] : ["jsPlugins"]),
    ...(isDeepStrictEqual(settings, expected.settings) ? [] : ["settings"]),
    ...(isDeepStrictEqual(lintConfig?.overrides?.slice(-expected.overrides.length), expected.overrides)
      ? []
      : ["overrides"])
  ];
}
