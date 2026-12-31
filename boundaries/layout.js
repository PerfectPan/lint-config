import { basename, posix } from "node:path";

import {
  buildScopes,
  contextDirectory,
  contextFacadeFile,
  entryFileOf,
  expandBraces,
  hasContextFacade,
  isFilePattern,
  joinPosix,
  normalizeRelPath,
  pkgDir,
  pkgSrc,
  sortedLayers
} from "./scopes.js";

const TEST_EXT_RE = /\.(?:test|spec)\.(ts|tsx)$/u;
const SOURCE_EXT_RE = /\.(?:ts|tsx)$/u;
const GLOB_META_NO_BRACES_RE = /[*?[\]]|[@+!]\(/u;
const WINDOWS_ABS_RE = /^[A-Za-z]:/u;

function hasGlobMeta(pattern) {
  if (GLOB_META_NO_BRACES_RE.test(pattern)) {
    return true;
  }
  const expanded = expandBraces(pattern);
  return expanded.length > 1 || expanded[0] !== pattern;
}

function cleanMatchPath(value) {
  return normalizeRelPath(value);
}

/** Match a POSIX relative path against a glob using Node's native `path.posix.matchesGlob`. */
export function matchLayoutGlob(relPath, pattern) {
  const cleanPath = cleanMatchPath(relPath);
  const cleanPattern = cleanMatchPath(pattern);
  if (cleanPattern === "") {
    return false;
  }
  return posix.matchesGlob(cleanPath, cleanPattern);
}

function isValidLayoutGlob(pattern) {
  if (typeof pattern !== "string" || pattern.length === 0) {
    return false;
  }
  const raw = pattern.replaceAll("\\", "/");
  if (raw.startsWith("/") || WINDOWS_ABS_RE.test(raw)) {
    return false;
  }
  for (const alternative of expandBraces(raw)) {
    if (alternative.startsWith("/") || WINDOWS_ABS_RE.test(alternative)) {
      return false;
    }
    if (alternative.split("/").includes("..")) {
      return false;
    }
  }
  return true;
}

function isValidLayout(layout) {
  if (layout === null || typeof layout !== "object" || Array.isArray(layout)) {
    return false;
  }
  if (!Array.isArray(layout.allow) || layout.allow.length === 0 || !layout.allow.every(isValidLayoutGlob)) {
    return false;
  }
  if (layout.forbid !== undefined && (!Array.isArray(layout.forbid) || !layout.forbid.every(isValidLayoutGlob))) {
    return false;
  }
  return true;
}

function validateLayoutObject(label, layout, problems) {
  if (layout === null || typeof layout !== "object" || Array.isArray(layout)) {
    problems.push(`${label}: layout must be an object with allow (and optional forbid)`);
    return;
  }
  if (!Array.isArray(layout.allow) || layout.allow.length === 0) {
    problems.push(`${label}: layout.allow must be a non-empty array of relative globs`);
  } else {
    for (const glob of layout.allow) {
      if (!isValidLayoutGlob(glob)) {
        problems.push(`${label}: invalid layout.allow glob "${String(glob)}"`);
      }
    }
  }
  if (layout.forbid !== undefined) {
    if (!Array.isArray(layout.forbid)) {
      problems.push(`${label}: layout.forbid must be an array of relative globs`);
    } else {
      for (const glob of layout.forbid) {
        if (!isValidLayoutGlob(glob)) {
          problems.push(`${label}: invalid layout.forbid glob "${String(glob)}"`);
        }
      }
    }
  }
}

/** Validate all `LayerRule.layout` and `ContextRule.layerLayouts` declarations. */
export function validateManifestLayouts(manifest, problems) {
  for (const [layerName, layerRule] of Object.entries(manifest.layers)) {
    if (layerRule.layout !== undefined) {
      validateLayoutObject(`layer "${layerName}"`, layerRule.layout, problems);
    }
  }
  for (const [pkgName, pkgRule] of Object.entries(manifest.packages)) {
    for (const [ctxName, ctxRule] of Object.entries(pkgRule.contexts)) {
      const kindLayers = manifest.kinds[ctxRule.kind] ?? [];
      for (const [layerName, layout] of Object.entries(ctxRule.layerLayouts ?? {})) {
        if (layout === undefined) {
          continue;
        }
        if (!Object.hasOwn(manifest.layers, layerName)) {
          problems.push(`${pkgName}/${ctxName}: layerLayouts references unknown layer "${layerName}"`);
          continue;
        }
        if (!kindLayers.includes(layerName)) {
          problems.push(
            `${pkgName}/${ctxName}: layerLayouts references layer "${layerName}" not enabled by kind "${ctxRule.kind}"`
          );
          continue;
        }
        validateLayoutObject(`${pkgName}/${ctxName}:${layerName}`, layout, problems);
      }
    }
  }
}

function relativeInsideLayer(probeFile, ctxRoot, layerPath) {
  const normLayer = normalizeRelPath(layerPath);
  if (normLayer === "") {
    const prefix = `${ctxRoot}/`;
    return probeFile.startsWith(prefix) ? probeFile.slice(prefix.length) : undefined;
  }
  let bestPrefixLen = -1;
  let bestRel;
  const record = (prefixLen, rel) => {
    if (prefixLen > bestPrefixLen) {
      bestPrefixLen = prefixLen;
      bestRel = rel;
    }
  };
  for (const expanded of expandBraces(normLayer)) {
    const cleanExpanded = normalizeRelPath(expanded);
    if (!hasGlobMeta(cleanExpanded)) {
      const prefix = `${joinPosix(ctxRoot, cleanExpanded)}/`;
      if (probeFile.startsWith(prefix)) {
        record(prefix.length - 1, probeFile.slice(prefix.length));
      }
      continue;
    }
    const layerPattern = joinPosix(ctxRoot, cleanExpanded);
    const probeSegs = probeFile.split("/");
    for (let k = probeSegs.length - 1; k >= 1; k -= 1) {
      const candidatePrefix = probeSegs.slice(0, k).join("/");
      if (matchLayoutGlob(candidatePrefix, layerPattern)) {
        record(candidatePrefix.length, probeSegs.slice(k).join("/"));
        break;
      }
    }
  }
  return bestRel;
}

function cloneLayout(layout) {
  return {
    allow: [...layout.allow],
    ...(layout.forbid !== undefined ? { forbid: [...layout.forbid] } : {})
  };
}

/**
 * Build a pure JSON-serializable layout spec for one package, or `undefined` when neither
 * `forbidInternalIndex` nor any valid active layer layout applies to the package.
 */
export function buildPackageLayoutSpec(manifest, pkgName) {
  const pkgRule = manifest.packages[pkgName];
  if (pkgRule === undefined) {
    return undefined;
  }
  const orderedLayers = sortedLayers(manifest.layers);
  const pkgFolder = pkgDir(pkgRule.folder);
  const pkgForbidIndex = pkgRule.forbidInternalIndex === true;
  const exemptSet = new Set();
  const entrySet = new Set();

  for (const entry of pkgRule.entries ?? []) {
    const normEntry = normalizeRelPath(entryFileOf(pkgRule, entry));
    exemptSet.add(normEntry);
    entrySet.add(normEntry);
  }
  for (const [areaName, areaRule] of Object.entries(pkgRule.areas ?? {})) {
    if (areaRule.path === undefined || areaRule.path === "") {
      continue;
    }
    const normArea = joinPosix(pkgFolder, normalizeRelPath(areaRule.path));
    if (areaName === "entry" && entrySet.size > 0 && !entrySet.has(normArea)) {
      continue;
    }
    if (isFilePattern(normArea) && /\/index\.(?:ts|tsx)$/u.test(normArea) && !hasGlobMeta(normArea)) {
      exemptSet.add(normArea);
    }
  }

  const contexts = [];
  let hasAnyRule = pkgForbidIndex;

  for (const [ctxName, ctxRule] of Object.entries(pkgRule.contexts)) {
    const kindLayers = manifest.kinds[ctxRule.kind] ?? [];
    const activeLayers = orderedLayers.filter(([name]) => kindLayers.includes(name));
    const ctxRoot = contextDirectory(pkgRule, ctxName, ctxRule);
    const facadeFile = hasContextFacade(ctxRule)
      ? joinPosix(ctxRoot, normalizeRelPath(contextFacadeFile(ctxRule)))
      : undefined;
    if (facadeFile !== undefined) {
      exemptSet.add(facadeFile);
    }

    const activeLayerLayouts = activeLayers.flatMap(([layerName, layerRule]) => {
      const layout = ctxRule.layerLayouts?.[layerName] ?? layerRule.layout;
      if (layout === undefined || !isValidLayout(layout)) {
        return [];
      }
      return [{ layerName, path: normalizeRelPath(layerRule.path), layout: cloneLayout(layout) }];
    });

    const forbidIndex = ctxRule.forbidInternalIndex === true;
    if (forbidIndex || activeLayerLayouts.length > 0) {
      hasAnyRule = true;
    }

    contexts.push({
      name: ctxName,
      root: ctxRoot,
      forbidIndex,
      ...(facadeFile !== undefined ? { facadeFile } : {}),
      activeLayerLayouts
    });
  }

  if (!hasAnyRule) {
    return undefined;
  }

  const scopeTable = buildScopes(manifest)
    .filter((scope) => scope.packageKey === pkgName)
    .map((scope) => ({
      pattern: normalizeRelPath(scope.pattern),
      file: scope.file === true,
      ...(scope.context !== undefined ? { context: scope.context } : {}),
      ...(scope.contextKind !== undefined ? { contextKind: scope.contextKind } : {}),
      ...(scope.layer !== undefined ? { layer: scope.layer } : {}),
      ...(scope.layerName !== undefined ? { layerName: scope.layerName } : {}),
      ...(scope.layerPath !== undefined ? { layerPath: scope.layerPath } : {}),
      ...(scope.undeclared === true ? { undeclared: true } : {})
    }));

  return {
    packageKey: pkgName,
    srcPrefix: pkgSrc(pkgRule.folder),
    manifestPath: manifest.manifestPath,
    pkgForbidIndex,
    exemptIndexFiles: [...exemptSet].toSorted((a, b) => a.localeCompare(b)),
    scopeTable,
    contexts
  };
}

function sameStem(left, right) {
  return left.replace(/\.(?:ts|tsx)$/u, "") === right.replace(/\.(?:ts|tsx)$/u, "");
}

function testSourceCandidates(relFile, isTest, existingSources) {
  if (!isTest || !TEST_EXT_RE.test(relFile)) {
    return [relFile];
  }
  const primary = relFile.replace(TEST_EXT_RE, ".$1");
  const alt = primary.endsWith(".tsx") ? `${primary.slice(0, -4)}.ts` : `${primary.slice(0, -3)}.tsx`;
  if (existingSources !== undefined) {
    const present = [primary, alt].filter((candidate) => existingSources.has(candidate));
    if (present.length > 0) {
      return present;
    }
  }
  return [primary, alt];
}

/**
 * Resolve the owning scope entry for a repository-relative source (or colocated test) path
 * using the exact precedence order emitted by `buildScopes`.
 */
export function resolveLayoutOwner(rawRelFile, pkgSpec, { isTest = false, existingSources } = {}) {
  const relFile = normalizeRelPath(rawRelFile);
  const candidates = testSourceCandidates(relFile, isTest, existingSources);
  return pkgSpec.scopeTable.find((entry) => {
    if (entry.file) {
      return candidates.some((candidate) => matchLayoutGlob(candidate, entry.pattern));
    }
    return matchLayoutGlob(candidates[0], `${entry.pattern}/**`);
  });
}

function isExemptIndex(probeFile, pkgSpec, isTest) {
  if (pkgSpec.exemptIndexFiles.includes(probeFile)) {
    return true;
  }
  return isTest && pkgSpec.exemptIndexFiles.some((exempt) => sameStem(exempt, probeFile));
}

/**
 * Evaluate a repository-relative source (or colocated test) path against one package's layout spec.
 * Returns a `[layout] ...` diagnostic string on violation, or `undefined` when allowed (or delegated to `[context-kind]`).
 */
export function checkFileLayout(rawRelFile, pkgSpec, { isTest = false, existingSources } = {}) {
  const relFile = normalizeRelPath(rawRelFile);
  if (!relFile.startsWith(`${pkgSpec.srcPrefix}/`) || relFile.endsWith(".d.ts") || !SOURCE_EXT_RE.test(relFile)) {
    return undefined;
  }

  const probeFile = isTest && TEST_EXT_RE.test(relFile) ? relFile.replace(TEST_EXT_RE, ".$1") : relFile;
  const owner = resolveLayoutOwner(relFile, pkgSpec, { isTest, existingSources });
  if (owner?.layer === "absent") {
    return undefined;
  }
  const owningContext =
    owner?.context !== undefined ? pkgSpec.contexts.find((ctx) => ctx.name === owner.context) : undefined;

  const base = basename(probeFile);
  const forbidIndex = pkgSpec.pkgForbidIndex || owningContext?.forbidIndex === true;
  if (forbidIndex && (base === "index.ts" || base === "index.tsx") && !isExemptIndex(probeFile, pkgSpec, isTest)) {
    return `[layout] internal index file ${relFile} is forbidden; import concrete modules directly and expose public symbols only through declared facades (${pkgSpec.manifestPath})`;
  }

  if (
    owningContext === undefined ||
    (owningContext.facadeFile !== undefined &&
      (probeFile === owningContext.facadeFile || (isTest && sameStem(probeFile, owningContext.facadeFile))))
  ) {
    return undefined;
  }

  for (const entry of owningContext.activeLayerLayouts) {
    const relInside = relativeInsideLayer(probeFile, owningContext.root, entry.path);
    if (relInside === undefined) {
      continue;
    }
    const forbidden = entry.layout.forbid?.some((glob) => matchLayoutGlob(relInside, glob)) === true;
    const allowed = entry.layout.allow.some((glob) => matchLayoutGlob(relInside, glob));
    if (forbidden || !allowed) {
      return `[layout] ${relFile} does not match ${owningContext.name}/${entry.layerName} layout (allow: ${entry.layout.allow.join(", ")}) (${pkgSpec.manifestPath})`;
    }
  }

  return undefined;
}
