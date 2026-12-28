import { matchesGlob } from "node:path";

import { entryFileOf, pkgSrc, scopeOf } from "./scopes.js";

const isExactFile = (pattern) => !/[*?[\]{}]/.test(pattern);
const wildcardCount = (pattern) => (pattern.match(/[*?[\]{}]/g) ?? []).length;

export function expandBraces(pattern) {
  const open = pattern.indexOf("{");
  if (open < 0) {
    return [pattern];
  }
  let depth = 0;
  let close = -1;
  const parts = [];
  let start = open + 1;
  for (let i = open; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        parts.push(pattern.slice(start, i));
        close = i;
        break;
      }
    } else if (ch === "," && depth === 1) {
      parts.push(pattern.slice(start, i));
      start = i + 1;
    }
  }
  if (close < 0 || parts.length <= 1) {
    return [pattern];
  }
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  return parts.flatMap((part) => expandBraces(`${head}${part}${tail}`));
}

export function representative(pattern) {
  return expandBraces(pattern)[0]
    .replace(/\/\*\*$/, "/__probe__.ts")
    .replaceAll("**", "__probe__")
    .replaceAll("*", "__probe__")
    .replaceAll("?", "x");
}

function isActiveScope(scope) {
  return scope !== undefined && scope.undeclared !== true && scope.layer !== "absent";
}

function scopePriority(scopes, pattern) {
  const owner = scopeOf(scopes, representative(pattern));
  if (owner === undefined) {
    return scopes.length;
  }
  return scopes.indexOf(owner);
}

// Sort least-specific to most-specific so later regions win: lower-priority scopes come first (matching reverse
// `scopeOf` order, so a parent scope's sub-region never shadows a nested child scope), then within one scope
// globs precede exact files, shorter literal prefixes precede longer ones, and more wildcards precede fewer.
function compareRegions(scopes) {
  return (left, right) => {
    const scopeDiff = scopePriority(scopes, right) - scopePriority(scopes, left);
    if (scopeDiff !== 0) {
      return scopeDiff;
    }
    const exactDiff = Number(isExactFile(left)) - Number(isExactFile(right));
    if (exactDiff !== 0) {
      return exactDiff;
    }
    const litDiff = left.replaceAll("*", "").length - right.replaceAll("*", "").length;
    if (litDiff !== 0) {
      return litDiff;
    }
    const wildDiff = wildcardCount(right) - wildcardCount(left);
    if (wildDiff !== 0) {
      return wildDiff;
    }
    return left.localeCompare(right);
  };
}

function scopeGlobs(ruleScope) {
  return [...(ruleScope?.files ?? []), ...(ruleScope?.except ?? [])];
}

function intersectSegment(a, b) {
  if (a === "*") {
    return b;
  }
  if (b === "*") {
    return a;
  }
  if (!a.includes("*")) {
    return a;
  }
  if (!b.includes("*")) {
    return b;
  }
  return a.replaceAll("*", "").length >= b.replaceAll("*", "").length ? a : b;
}

function specializeWildcardSegments(glob, scopes) {
  const out = new Set();
  const probeScope = scopeOf(scopes, representative(glob));
  if (isActiveScope(probeScope)) {
    out.add(glob);
  }
  const hasTrailingGlobstar = glob.endsWith("/**");
  const baseGlob = hasTrailingGlobstar ? glob.slice(0, -3) : glob;
  const globSegs = baseGlob.split("/");
  for (const scope of scopes) {
    if (!isActiveScope(scope) || scope.file === true) {
      continue;
    }
    for (const dir of expandBraces(scope.pattern)) {
      const dirSegs = dir.split("/");
      if (globSegs.length < dirSegs.length) {
        if (
          hasTrailingGlobstar &&
          globSegs.every((seg, i) => matchesGlob(seg, dirSegs[i]) || matchesGlob(dirSegs[i], seg))
        ) {
          const merged = globSegs.map((seg, i) => intersectSegment(seg, dirSegs[i]));
          out.add(`${[...merged, ...dirSegs.slice(globSegs.length)].join("/")}/**`);
        }
        continue;
      }
      if (dirSegs.every((seg, i) => matchesGlob(seg, globSegs[i]) || matchesGlob(globSegs[i], seg))) {
        const merged = dirSegs.map((seg, i) => intersectSegment(seg, globSegs[i]));
        const joined = [...merged, ...globSegs.slice(dirSegs.length)].join("/");
        out.add(hasTrailingGlobstar ? `${joined}/**` : joined);
      }
    }
  }
  return [...out];
}

function addOverlapSpecializations(out, prefix, tail, dirSegs, scopes) {
  const tailSegs = tail.split("/");
  const maxOverlap = Math.min(dirSegs.length, tailSegs.length - 1);
  for (let k = 1; k <= maxOverlap; k += 1) {
    const dirSuffix = dirSegs.slice(-k);
    const tailPrefix = tailSegs.slice(0, k);
    if (!dirSuffix.every((seg, idx) => matchesGlob(seg, tailPrefix[idx]) || matchesGlob(tailPrefix[idx], seg))) {
      continue;
    }
    const headDir = dirSegs.slice(0, -k).join("/");
    const prefixOk =
      prefix === "" ||
      headDir.startsWith(prefix) ||
      `${headDir}/`.startsWith(prefix) ||
      (prefix.includes("*") && headDir !== "" && matchesGlob(`${headDir}/__probe__`, `${prefix}**`));
    if (!prefixOk) {
      continue;
    }
    const overlap = dirSuffix.map((seg, idx) => intersectSegment(seg, tailPrefix[idx]));
    const combined = [...dirSegs.slice(0, -k), ...overlap, ...tailSegs.slice(k)].join("/");
    const expanded = combined.endsWith("/**") ? specializeWildcardSegments(combined, scopes) : [combined];
    for (const entry of expanded) {
      out.add(entry);
    }
  }
}

// Specialize cross-directory globs (containing `**/` or wildcard segments that span scopes) against each matching
// active scope so every sub-region inherits its owning scope's rules and sorts after that scope.
function specializeDoubleStar(glob, scopes) {
  const out = new Set();
  const probeScope = scopeOf(scopes, representative(glob));
  if (isActiveScope(probeScope)) {
    out.add(glob);
  }
  const splits = [];
  for (let idx = glob.indexOf("**/"); idx >= 0; idx = glob.indexOf("**/", idx + 3)) {
    splits.push([glob.slice(0, idx), glob.slice(idx + 3)]);
  }
  for (const scope of scopes) {
    if (!isActiveScope(scope) || scope.file === true) {
      continue;
    }
    for (const dir of expandBraces(scope.pattern)) {
      const dirSegs = dir.split("/");
      const coversWholeDir =
        matchesGlob(representative(`${dir}/**`), glob) &&
        matchesGlob(representative(`${dir}/**`).replace(/\.ts$/, ".tsx"), glob);
      for (const [prefix, tail] of splits) {
        addOverlapSpecializations(out, prefix, tail, dirSegs, scopes);
        if (coversWholeDir) {
          continue;
        }
        const underPrefix =
          prefix === "" ||
          dir.startsWith(prefix) ||
          `${dir}/`.startsWith(prefix) ||
          (prefix.includes("*") && matchesGlob(`${dir}/__probe__`, `${prefix}**`));
        if (underPrefix) {
          out.add(`${dir}/**/${tail}`);
          continue;
        }
        // Handle concrete prefix crossing a wildcard scope segment (e.g. `domain/order/**/exempt/**` vs `domain/*/adapters`).
        const prefixSegs = prefix.replace(/\/$/, "").split("/");
        if (
          dir.includes("*") &&
          prefixSegs.length < dirSegs.length &&
          prefixSegs.every((seg, i) => matchesGlob(seg, dirSegs[i]))
        ) {
          out.add(`${[...prefixSegs, ...dirSegs.slice(prefixSegs.length)].join("/")}/**/${tail}`);
        }
      }
    }
  }
  return [...out];
}

function specializeGlob(glob, scopes) {
  if (glob.includes("**/")) {
    return specializeDoubleStar(glob, scopes);
  }
  if (glob.includes("*")) {
    return specializeWildcardSegments(glob, scopes);
  }
  return [glob];
}

export function ruleRegions(manifest, scopes, targetPkg) {
  const pkgEntries =
    targetPkg === undefined
      ? Object.values(manifest.packages)
      : manifest.packages[targetPkg] === undefined
        ? []
        : [manifest.packages[targetPkg]];
  const ownScopes = targetPkg === undefined ? scopes : scopes.filter((scope) => scope.packageKey === targetPkg);
  const locatedGlobs = [
    ...Object.values(manifest.pinned ?? {}).flat(),
    ...(manifest.dynamicImportExcept ?? []),
    ...(manifest.importNames ?? []).flatMap((rule) => scopeGlobs(rule.in)),
    ...(manifest.syntax ?? []).flatMap((rule) => scopeGlobs(rule.in)),
    ...(manifest.globals ?? []).flatMap((rule) => scopeGlobs(rule.in))
  ].flatMap((glob) => expandBraces(glob).flatMap((expanded) => specializeGlob(expanded, ownScopes)));
  const activeScopes = ownScopes.filter((scope) => scope.layer !== "absent");
  const regions = new Set([
    ...pkgEntries.map((pkg) => `${pkgSrc(pkg.folder)}/**`),
    ...pkgEntries.flatMap((pkg) => (pkg.entries ?? []).flatMap((entry) => expandBraces(entryFileOf(pkg, entry)))),
    ...activeScopes.flatMap((scope) => expandBraces(scope.file === true ? scope.pattern : `${scope.pattern}/**`)),
    ...locatedGlobs
  ]);
  return [...regions].toSorted(compareRegions(ownScopes));
}
