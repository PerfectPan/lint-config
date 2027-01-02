import { INLINE_TYPE_EXPORT, INLINE_TYPE_IMPORT } from "../dependency-nodes.js";
import { testPoliciesOf } from "../policies/package.js";
import { bannedPinnedPatterns, escapeRegExp, matchesAnyPath } from "./pinned.js";
import { expandRegionGlobs, resolveRegionScope, ruleRegions } from "./regions.js";
import { buildPackageLayoutSpec } from "../../layout.js";
import {
  declarationFilesOf,
  nonTsSourceFilesOf,
  pkgDir,
  pkgSrc,
  sourceFilesOf,
  testBoundaryConfig,
  testExcludeGlobsOf,
  testFilesOf
} from "../../scopes.js";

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
  return globs.flatMap((glob) => {
    if (glob.startsWith("**/")) {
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

function regionOverride(manifest, scopes, baseExcludes, absentPatterns, region, excludedRegions) {
  const { scope: sourceScope, probe } = resolveRegionScope(scopes, region, excludedRegions);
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
  const isHigherPriorityFile = sourceScope?.file === true && sourceScope.layer !== "public";
  const excludes = isHigherPriorityFile
    ? [...baseExcludes, ...excludedRegions]
    : [...baseExcludes, ...absentPatterns, ...excludedRegions];
  return {
    files: [region],
    excludeFiles: excludes,
    plugins: ["import"],
    rules
  };
}

function absentOverrides(manifest, scopes, nonTsSourceFiles, testExcludes) {
  return scopes
    .filter((scope) => scope.layer === "absent")
    .map((scope) => {
      const higherPriorityFiles = scopes
        .filter((other) => other.packageKey === scope.packageKey && other.file === true && other.layer !== "public")
        .flatMap((other) => expandRegionGlobs(other.pattern));
      return {
        files: expandRegionGlobs(`${scope.pattern}/**`),
        excludeFiles: [...testExcludes, ...nonTsSourceFiles, ...higherPriorityFiles],
      rules: {
        "eslint-js/no-restricted-syntax": [
          "error",
          {
            selector: "Program",
            message: `[context-kind] ${scope.context} is ${scope.contextKind} and does not allow ${scope.layerPath ?? scope.layerName}/ (${manifest.manifestPath})`
          }
        ]
      }
    };
  });
}

/**
 * Generates disjoint per-region overrides (oxlint replaces a rule's options wholesale when overrides overlap, so each
 * region excludes every more specific region that follows it), dedicated `[context-kind]` overrides for absent layers
 * (excluded from normal regions so no rule sub-region can shadow them), and the always-on `source-file` override.
 */
function layoutOverrides(manifest, targetManifest, testExcludes) {
  const out = [];
  for (const [pkgName, pkgRule] of Object.entries(targetManifest.packages)) {
    const spec = buildPackageLayoutSpec(manifest, pkgName);
    if (spec === undefined) {
      continue;
    }
    const srcGlob = `${pkgSrc(pkgRule.folder)}/**/*.{ts,tsx}`;
    const pkgNonTs = `${pkgSrc(pkgRule.folder)}/**/*.{d.ts,js,jsx,mjs,cjs,mts,cts}`;
    out.push({
      files: [srcGlob],
      excludeFiles: [...testExcludes, pkgNonTs],
      rules: {
        "boundary-layout/path": ["error", { root: manifest.root, spec }]
      }
    });
  }
  return out;
}

function escapeLiteralBraces(pattern) {
  if (!pattern.includes("{") && !pattern.includes("}")) {
    return pattern;
  }
  const toEscape = new Set();
  const stack = [];
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "{") {
      stack.push({ openIdx: i, hasComma: false });
    } else if (ch === "," && stack.length > 0) {
      stack[stack.length - 1].hasComma = true;
    } else if (ch === "}") {
      const top = stack.pop();
      if (top === undefined) {
        toEscape.add(i);
      } else if (!top.hasComma) {
        toEscape.add(top.openIdx);
        toEscape.add(i);
      }
    }
  }
  for (const unclosed of stack) {
    toEscape.add(unclosed.openIdx);
  }
  if (toEscape.size === 0) {
    return pattern;
  }
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    if (toEscape.has(i)) {
      out += "\\";
    }
    out += pattern[i];
  }
  return out;
}

function escapeOverrideGlobs(override) {
  const escaped = { ...override, files: override.files.map(escapeLiteralBraces) };
  if (override.excludeFiles !== undefined) {
    escaped.excludeFiles = override.excludeFiles.map(escapeLiteralBraces);
  }
  return escaped;
}

export function buildRuleOverrides(manifest, scopes, targetPkg) {
  const targetDir = targetPkg === undefined ? undefined : pkgDir(manifest.packages[targetPkg].folder);
  const targetManifest =
    targetPkg === undefined ? manifest : { ...manifest, packages: { [targetPkg]: manifest.packages[targetPkg] } };
  const ownScopes = targetPkg === undefined ? scopes : scopes.filter((scope) => scope.packageKey === targetPkg);
  const nonTsSourceFiles = nonTsSourceFilesOf(targetManifest);
  const absentPatterns = ownScopes
    .filter((scope) => scope.layer === "absent")
    .flatMap((scope) => expandRegionGlobs(`${scope.pattern}/**`));
  const testExcludes = testExcludeGlobsOf(manifest, targetPkg);
  const baseExcludes = [...testExcludes, ...nonTsSourceFiles];
  const regions = ruleRegions(manifest, scopes, targetPkg);
  const overrides = [
    ...regions.map((region, index) =>
      regionOverride(manifest, ownScopes, baseExcludes, absentPatterns, region, regions.slice(index + 1))
    ),
    ...absentOverrides(manifest, ownScopes, nonTsSourceFiles, testExcludes),
    {
      files: nonTsSourceFiles,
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
    },
    ...layoutOverrides(manifest, targetManifest, testExcludes)
  ];
  return (
    targetDir === undefined
      ? overrides
      : overrides.map((override) => toPackageRelativeOverride(targetDir, override)).filter(Boolean)
  ).map(escapeOverrideGlobs);
}

function boundariesDepsOverride(targetDir, files, excludeFiles, defaultPolicy, policies) {
  const override = {
    files,
    excludeFiles,
    plugins: ["import"],
    rules: {
      "boundaries/dependencies": [
        "error",
        {
          default: defaultPolicy,
          checkAllOrigins: true,
          checkUnknownLocals: true,
          // Package entries and context facades live in `boundaries/files` categories inside their package's `src`
          // element, so imports among them are internal to one element and would bypass rules without this.
          checkInternals: true,
          policies
        }
      ]
    }
  };
  const resolved = targetDir === undefined ? override : toPackageRelativeOverride(targetDir, override);
  return resolved === undefined ? undefined : escapeOverrideGlobs(resolved);
}

export function dependencyOverride(manifest, scopes, policies, targetPkg) {
  const targetDir = targetPkg === undefined ? undefined : pkgDir(manifest.packages[targetPkg].folder);
  const targetManifest =
    targetPkg === undefined ? manifest : { ...manifest, packages: { [targetPkg]: manifest.packages[targetPkg] } };
  return boundariesDepsOverride(
    targetDir,
    sourceFilesOf(targetManifest),
    [...testExcludeGlobsOf(manifest, targetPkg), ...declarationFilesOf(targetManifest)],
    "disallow",
    policies
  );
}

export function testDependencyOverride(manifest, targetPkg) {
  const config = testBoundaryConfig(manifest);
  if (config === undefined) {
    return undefined;
  }
  const files = testFilesOf(manifest, targetPkg, config);
  if (files.length === 0) {
    return undefined;
  }
  const targetDir = targetPkg === undefined ? undefined : pkgDir(manifest.packages[targetPkg].folder);
  return boundariesDepsOverride(
    targetDir,
    files,
    ["**/*.d.{ts,mts,cts}", ...config.exclude],
    "allow",
    testPoliciesOf(manifest, targetPkg)
  );
}
