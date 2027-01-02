import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { ADDITIONAL_DEPENDENCY_NODES } from "./dependency-nodes.js";
import { policiesOfPackage } from "./policies/package.js";
import { buildRuleOverrides, dependencyOverride, testDependencyOverride } from "./rules/overrides.js";
import { buildPackageLayoutSpec } from "../layout.js";
import { buildScopes, elementsOf, entryFilesOf, filesOf, joinPosix, pkgDir, testExcludeGlobsOf } from "../scopes.js";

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

function normalizeOptions(options) {
  if (options !== null && typeof options === "object" && "manifest" in options && "package" in options) {
    return { manifest: options.manifest, targetPkg: options.package };
  }
  return { manifest: options, targetPkg: undefined };
}

function tsconfigProjects(manifest, targetPkg) {
  if (targetPkg !== undefined) {
    const pkg = manifest.packages[targetPkg];
    if (pkg !== undefined) {
      const abs = join(manifest.root, pkgDir(pkg.folder), "tsconfig.json");
      if (existsSync(abs)) {
        return [abs];
      }
    }
    const rootAbs = join(manifest.root, "tsconfig.json");
    return existsSync(rootAbs) ? [rootAbs] : [];
  }
  const existing = Object.values(manifest.packages)
    .map((pkg) => joinPosix(pkgDir(pkg.folder), "tsconfig.json"))
    .filter((relPath) => existsSync(join(manifest.root, relPath)));
  if (existing.length > 0) {
    return [...new Set(existing)];
  }
  return existsSync(join(manifest.root, "tsconfig.json")) ? ["tsconfig.json"] : [];
}

function undeclaredPackageOverrides(manifest, targetPkg) {
  const testExcludes = testExcludeGlobsOf(manifest, targetPkg);
  return [
    {
      files: ["src/**/*.{ts,tsx}"],
      excludeFiles: [...testExcludes, "src/**/*.d.ts"],
      rules: {
        "eslint-js/no-restricted-syntax": [
          "error",
          {
            selector: "Program",
            message: `[undeclared-source] package ${targetPkg} is not declared in ${manifest.manifestPath}`
          }
        ]
      }
    },
    {
      files: ["src/**/*.{d.ts,js,jsx,mjs,cjs,mts,cts}"],
      excludeFiles: [...testExcludes],
      rules: {
        "eslint-js/no-restricted-syntax": [
          "error",
          {
            selector: "Program",
            message:
              "[source-file] only .ts/.tsx sources belong under src/; declaration and JavaScript files hide imports"
          }
        ]
      }
    }
  ];
}

/** Generate `jsPlugins`, `settings` and `overrides` for `defineLint({ boundaries })`. */
export function boundaryLint(options) {
  const { manifest, targetPkg } = normalizeOptions(options);
  const scopes = buildScopes(manifest);
  const packageNames = Object.keys(manifest.packages);
  const entryFiles = entryFilesOf(manifest);
  const projects = tsconfigProjects(manifest, targetPkg);
  const targetPackages = targetPkg !== undefined ? [targetPkg] : packageNames;
  const hasLayout = targetPackages.some((pkgName) => buildPackageLayoutSpec(manifest, pkgName) !== undefined);
  const overrides =
    targetPkg !== undefined && !Object.hasOwn(manifest.packages, targetPkg)
      ? undeclaredPackageOverrides(manifest, targetPkg)
      : (() => {
          const policies =
            targetPkg !== undefined
              ? policiesOfPackage(manifest, scopes, targetPkg)
              : packageNames.flatMap((pkgName) => policiesOfPackage(manifest, scopes, pkgName));
          const testDepOverride = testDependencyOverride(manifest, targetPkg);
          return [
            dependencyOverride(manifest, scopes, policies, targetPkg),
            ...(testDepOverride !== undefined ? [testDepOverride] : []),
            ...buildRuleOverrides(manifest, scopes, targetPkg)
          ];
        })();

  return {
    jsPlugins: [
      { name: "boundaries", specifier: resolvePlugin(manifest.root, "eslint-plugin-boundaries") },
      { name: "eslint-js", specifier: resolvePlugin(manifest.root, "oxlint-plugin-eslint") },
      ...(hasLayout
        ? [{ name: "boundary-layout", specifier: fileURLToPath(new URL("./layout-plugin.js", import.meta.url)) }]
        : [])
    ],
    settings: {
      "boundaries/root-path": manifest.root,
      "boundaries/elements": elementsOf(scopes, manifest),
      "boundaries/files": filesOf(scopes, entryFiles),
      "boundaries/flag-as-external": {
        customSourcePatterns: packageNames.flatMap((name) => [name, `${name}/**`])
      },
      "boundaries/dependency-nodes": ["require", "dynamic-import"],
      "boundaries/additional-dependency-nodes": structuredClone(ADDITIONAL_DEPENDENCY_NODES),
      "boundaries/legacy-templates": false,
      "import/resolver": {
        typescript: {
          alwaysTryTypes: true,
          ...(projects.length > 0 ? { project: projects } : {})
        }
      }
    },
    overrides
  };
}

/**
 * Compares a resolved lint config against generated boundary rules and returns missing plugins, mismatched or extra
 * `boundaries/*` settings, and missing or altered tail override indices.
 */
export function diffBoundaryLint(lintConfig, expected) {
  const actualPlugins = Array.isArray(lintConfig?.jsPlugins) ? lintConfig.jsPlugins : [];
  const missingPlugins = expected.jsPlugins.filter(
    (plugin) => !actualPlugins.some((candidate) => isDeepStrictEqual(candidate, plugin))
  );
  const rawSettings = lintConfig?.settings;
  const settings =
    typeof rawSettings === "object" && rawSettings !== null && !Array.isArray(rawSettings) ? rawSettings : undefined;
  const mismatchedSettings = Object.entries(expected.settings)
    .filter(
      ([key, value]) =>
        settings === undefined || !Object.hasOwn(settings, key) || !isDeepStrictEqual(settings[key], value)
    )
    .map(([key]) => key);
  const extraSettings =
    settings === undefined
      ? []
      : Object.keys(settings).filter((key) => key.startsWith("boundaries/") && !Object.hasOwn(expected.settings, key));
  const actualOverrides = Array.isArray(lintConfig?.overrides) ? lintConfig.overrides : undefined;
  const tailMissing = actualOverrides === undefined || actualOverrides.length < expected.overrides.length;
  const mismatchedOverrides = [];
  if (!tailMissing) {
    const start = actualOverrides.length - expected.overrides.length;
    for (let i = 0; i < expected.overrides.length; i += 1) {
      if (!isDeepStrictEqual(actualOverrides[start + i], expected.overrides[i])) {
        mismatchedOverrides.push(start + i);
      }
    }
  }
  return {
    missingPlugins,
    mismatchedSettings,
    extraSettings,
    expectedOverrideCount: expected.overrides.length,
    tailMissing,
    mismatchedOverrides
  };
}

/**
 * Returns the parts of the generated boundary rules (`jsPlugins`, `settings`, `overrides`) that a resolved lint
 * config lacks or places before another override.
 */
export function missingBoundaryRules(lintConfig, options) {
  const diff = diffBoundaryLint(lintConfig, boundaryLint(options));
  return [
    ...(diff.missingPlugins.length > 0 ? ["jsPlugins"] : []),
    ...(diff.mismatchedSettings.length > 0 || diff.extraSettings.length > 0 ? ["settings"] : []),
    ...(diff.tailMissing || diff.mismatchedOverrides.length > 0 ? ["overrides"] : [])
  ];
}
