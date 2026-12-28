import { matchesGlob } from "node:path";

import { INLINE_TYPE_EXPORT, INLINE_TYPE_IMPORT } from "./dependency-nodes.js";
import { representative, ruleRegions } from "./regions.js";
import {
  TEST_FILES,
  declarationFilesOf,
  nonTsSourceFilesOf,
  normalizeExports,
  pkgDir,
  scopeOf,
  sourceFilesOf
} from "../scopes.js";

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function matchesAnyPath(filePath, globs) {
  return globs.some((glob) => matchesGlob(filePath, glob));
}

function matchesRuleScope(probe, sourceScope, ruleScope) {
  if (
    ruleScope.packages !== undefined &&
    (sourceScope === undefined || !ruleScope.packages.includes(sourceScope.packageKey))
  ) {
    return false;
  }
  if (
    ruleScope.kinds !== undefined &&
    (sourceScope?.contextKind === undefined || !ruleScope.kinds.includes(sourceScope.contextKind))
  ) {
    return false;
  }
  if (
    ruleScope.layers !== undefined &&
    (sourceScope?.layer === undefined || !ruleScope.layers.includes(sourceScope.layer))
  ) {
    return false;
  }
  if (
    ruleScope.areas !== undefined &&
    (sourceScope?.area === undefined || !ruleScope.areas.includes(sourceScope.area))
  ) {
    return false;
  }
  if (ruleScope.files !== undefined && !matchesAnyPath(probe, ruleScope.files)) {
    return false;
  }
  if (ruleScope.except !== undefined && matchesAnyPath(probe, ruleScope.except)) {
    return false;
  }
  return true;
}

function bannedPinnedPatterns(manifest, probe) {
  const pinned = manifest.pinned ?? {};
  const allowed = new Set(
    Object.entries(pinned)
      .filter(([, globs]) => matchesAnyPath(probe, globs))
      .map(([specifier]) => specifier)
  );
  const patterns = [];
  for (const specifier of Object.keys(pinned).toSorted()) {
    if (allowed.has(specifier)) {
      continue;
    }
    const message = `[pinned] ${specifier} (or a subpath of it) is pinned to the paths declared in ${manifest.manifestPath}`;
    const hasAllowedSubpath = [...allowed].some((entry) => entry.startsWith(`${specifier}/`));
    if (!hasAllowedSubpath) {
      patterns.push({ regex: `^${escapeRegExp(specifier).replaceAll("\\*", ".*")}(/.+)?$`, message });
      continue;
    }
    // Rust regex (used by oxlint) has no lookahead, so block the exact root and any other declared subpaths explicitly.
    patterns.push({ regex: `^${escapeRegExp(specifier)}$`, message });
    const candidateSubpaths = new Set();
    const targetExports = normalizeExports(manifest.packages[specifier]?.exports);
    if (targetExports !== undefined) {
      for (const subpath of Object.keys(targetExports)) {
        if (subpath !== ".") {
          candidateSubpaths.add(subpath);
        }
      }
    }
    const prefix = `${specifier}/`;
    for (const pkg of Object.values(manifest.packages)) {
      for (const ext of pkg.external) {
        if (ext.startsWith(prefix)) {
          candidateSubpaths.add(ext.slice(prefix.length));
        }
      }
    }
    const exactBlocked = [];
    const treeBlocked = [];
    for (const subpath of [...candidateSubpaths].toSorted((a, b) => a.localeCompare(b))) {
      const full = `${specifier}/${subpath}`;
      if (allowed.has(full)) {
        continue;
      }
      if ([...allowed].some((entry) => entry.startsWith(`${full}/`))) {
        exactBlocked.push(subpath);
      } else {
        treeBlocked.push(subpath);
      }
    }
    if (exactBlocked.length > 0) {
      patterns.push({
        regex: `^${escapeRegExp(specifier)}/(${exactBlocked.map(escapeRegExp).join("|")})$`,
        message
      });
    }
    if (treeBlocked.length > 0) {
      patterns.push({
        regex: `^${escapeRegExp(specifier)}/(${treeBlocked.map(escapeRegExp).join("|")})(/.+)?$`,
        message
      });
    }
  }
  return patterns;
}

function importNameRulesFor(manifest, probe, sourceScope) {
  const patterns = [];
  const selectors = [];
  for (const rule of manifest.importNames ?? []) {
    if (!matchesRuleScope(probe, sourceScope, rule.in)) {
      continue;
    }
    const tag = rule.tag || "import-name";
    const esc = rule.specifier.replaceAll("'", "\\'");
    patterns.push({
      regex: `^${escapeRegExp(rule.specifier)}$`,
      allowImportNames: [...rule.allow],
      message: `[${tag}] only ${rule.allow.join(", ")} may be imported from ${rule.specifier}`
    });
    selectors.push({
      selector:
        `ImportExpression[source.value='${esc}'] , ` +
        `TSImportType > Literal[value='${esc}'] , ` +
        `ImportDeclaration[source.value='${esc}'] > ImportNamespaceSpecifier , ` +
        `ImportDeclaration[source.value='${esc}'] > ImportDefaultSpecifier , ` +
        `ExportAllDeclaration[source.value='${esc}'] , ` +
        `TSImportEqualsDeclaration > TSExternalModuleReference > Literal[value='${esc}'] , ` +
        `CallExpression[callee.name='require'][arguments.0.value='${esc}']`,
      message: `[${tag}] import ${rule.allow.join(", ")} by name from ${rule.specifier}`
    });
    if (rule.typeOnly === true) {
      selectors.push({
        selector:
          `ImportDeclaration[source.value='${esc}']:not([importKind='type']):not(${INLINE_TYPE_IMPORT}) , ` +
          `ExportNamedDeclaration[source.value='${esc}']:not([exportKind='type']):not(${INLINE_TYPE_EXPORT})`,
        message: `[${tag}] import or re-export ${rule.allow.join(", ")} only as an explicit type from ${rule.specifier}`
      });
    }
  }
  return { patterns, selectors };
}

function toPackageRelativeGlobs(dir, globs) {
  if (dir === undefined || dir === "") {
    return globs;
  }
  const prefix = `${dir}/`;
  const testSet = new Set(TEST_FILES);
  return globs.flatMap((glob) => {
    if (testSet.has(glob) || glob.startsWith("**/")) {
      return [glob];
    }
    if (glob.startsWith(prefix)) {
      return [glob.slice(prefix.length)];
    }
    return [];
  });
}

function toPackageRelativeOverride(dir, override) {
  if (dir === undefined || dir === "") {
    return override;
  }
  const files = toPackageRelativeGlobs(dir, override.files);
  if (files.length === 0) {
    return undefined;
  }
  const next = { ...override, files };
  if (override.excludeFiles !== undefined) {
    next.excludeFiles = toPackageRelativeGlobs(dir, override.excludeFiles);
  }
  return next;
}

function syntaxSelectorsFor(manifest, probe, sourceScope, pinnedPatterns, importNameSelectors) {
  const selectors = [];
  if (sourceScope?.undeclared === true) {
    selectors.push({
      selector: "Program",
      message: `[undeclared-source] declare the owning context or area before adding source (${manifest.manifestPath})`
    });
  }
  if (!matchesAnyPath(probe, manifest.dynamicImportExcept ?? [])) {
    selectors.push({
      selector: "ImportExpression[source.type!='Literal']",
      message:
        "[dynamic-import] dynamic import() needs a string literal specifier so that the import graph can be checked"
    });
  }
  for (const pattern of pinnedPatterns) {
    selectors.push({
      selector: `TSImportType > Literal[value=/${pattern.regex.replaceAll("/", "\\/")}/]`,
      message: pattern.message
    });
  }
  if (sourceScope?.entryRule !== undefined) {
    if (sourceScope.entryRule.exportStar !== true) {
      selectors.push({
        selector: "ExportAllDeclaration",
        message: "[entry-export] list re-exported names instead of export *"
      });
    }
    if (sourceScope.entryRule.pure === true) {
      selectors.push({
        selector:
          "Program > :not(ExportNamedDeclaration):not(ExportAllDeclaration) , Program > ExportNamedDeclaration[source=null]",
        message: "[entry-purity] a package entry only re-exports names from their owners"
      });
    }
  }
  selectors.push(...importNameSelectors);
  for (const rule of manifest.syntax ?? []) {
    if (!matchesRuleScope(probe, sourceScope, rule.in)) {
      continue;
    }
    for (const selector of rule.selectors) {
      selectors.push({
        selector,
        message: `[${rule.tag}] ${rule.message}`
      });
    }
  }
  return selectors;
}

function globalsFor(manifest, probe, sourceScope) {
  const entries = new Map();
  for (const rule of manifest.globals ?? []) {
    if (!matchesRuleScope(probe, sourceScope, rule.in)) {
      continue;
    }
    for (const name of rule.names) {
      entries.set(name, `[${rule.tag}] ${name} is not allowed in this scope`);
    }
  }
  return [...entries.entries()].map(([name, message]) => ({ name, message }));
}

function regionOverride(manifest, scopes, baseExcludes, region, excludedRegions) {
  const probe = representative(region);
  const sourceScope = scopeOf(scopes, probe);
  const pinnedPatterns = bannedPinnedPatterns(manifest, probe);
  const { patterns: importNamePatterns, selectors: importNameSelectors } = importNameRulesFor(
    manifest,
    probe,
    sourceScope
  );
  const patterns = [...pinnedPatterns, ...importNamePatterns];
  const syntax = syntaxSelectorsFor(manifest, probe, sourceScope, pinnedPatterns, importNameSelectors);
  const globals = globalsFor(manifest, probe, sourceScope);
  const rules = {
    "eslint-js/no-restricted-syntax": ["error", ...syntax]
  };
  if (patterns.length > 0) {
    rules["no-restricted-imports"] = ["error", { patterns }];
  }
  if (sourceScope?.nodeBuiltins === false) {
    rules["import/no-nodejs-modules"] = "error";
  }
  if (globals.length > 0) {
    rules["no-restricted-globals"] = ["error", { globals, checkGlobalObject: true }];
  }
  return {
    files: [region],
    excludeFiles: [...baseExcludes, ...excludedRegions],
    plugins: ["import"],
    rules
  };
}

function absentOverrides(manifest, scopes, nonTsSourceFiles) {
  return scopes
    .filter((scope) => scope.layer === "absent")
    .map((scope) => ({
      files: [`${scope.pattern}/**`],
      excludeFiles: [...TEST_FILES, ...nonTsSourceFiles],
      rules: {
        "eslint-js/no-restricted-syntax": [
          "error",
          {
            selector: "Program",
            message: `[context-kind] ${scope.context} is ${scope.contextKind} and does not allow ${scope.layerName}/ (${manifest.manifestPath})`
          }
        ]
      }
    }));
}

/**
 * Generates disjoint per-region overrides (oxlint replaces a rule's options wholesale when overrides overlap, so each
 * region excludes every more specific region that follows it), dedicated `[context-kind]` overrides for absent layers
 * (excluded from normal regions so no rule sub-region can shadow them), and the always-on `source-file` override.
 */
export function buildRuleOverrides(manifest, scopes, targetPkg) {
  const targetDir = targetPkg === undefined ? undefined : pkgDir(manifest.packages[targetPkg].folder);
  const targetManifest =
    targetPkg === undefined ? manifest : { ...manifest, packages: { [targetPkg]: manifest.packages[targetPkg] } };
  const ownScopes = targetPkg === undefined ? scopes : scopes.filter((scope) => scope.packageKey === targetPkg);
  const nonTsSourceFiles = nonTsSourceFilesOf(targetManifest);
  const absentPatterns = ownScopes.filter((scope) => scope.layer === "absent").map((scope) => `${scope.pattern}/**`);
  const baseExcludes = [...TEST_FILES, ...nonTsSourceFiles, ...absentPatterns];
  const regions = ruleRegions(manifest, scopes, targetPkg);
  const overrides = [
    ...regions.map((region, index) =>
      regionOverride(manifest, ownScopes, baseExcludes, region, regions.slice(index + 1))
    ),
    ...absentOverrides(manifest, ownScopes, nonTsSourceFiles),
    {
      files: nonTsSourceFiles,
      excludeFiles: TEST_FILES,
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
  return targetDir === undefined
    ? overrides
    : overrides.map((override) => toPackageRelativeOverride(targetDir, override)).filter(Boolean);
}

export function dependencyOverride(manifest, scopes, policies, targetPkg) {
  const targetDir = targetPkg === undefined ? undefined : pkgDir(manifest.packages[targetPkg].folder);
  const targetManifest =
    targetPkg === undefined ? manifest : { ...manifest, packages: { [targetPkg]: manifest.packages[targetPkg] } };
  const override = {
    files: sourceFilesOf(targetManifest),
    excludeFiles: [...TEST_FILES, ...declarationFilesOf(targetManifest)],
    plugins: ["import"],
    rules: {
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          checkAllOrigins: true,
          checkUnknownLocals: true,
          // Package entries and context public.ts files live in `boundaries/files` categories inside their package's
          // `src` element, so imports among them are internal to one element and would bypass rules without this.
          checkInternals: true,
          policies
        }
      ]
    }
  };
  return targetDir === undefined ? override : toPackageRelativeOverride(targetDir, override);
}
