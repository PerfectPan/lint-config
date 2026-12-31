import { matchesGlob, posix } from "node:path";

import { entryFileOf, expandBraces, pkgSrc, scopeOf } from "../../scopes.js";

const CHAR_CLASS_CANDIDATES = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-.";
const GLOB_SYNTAX_RE = /[*?[\]]|[@+!]\(/u;

export function expandExtglobAlternations(pattern) {
  if (!pattern.includes("@(")) {
    return [pattern];
  }
  for (let i = 0; i < pattern.length - 1; i += 1) {
    if (pattern[i] === "\\") {
      i += 1;
      continue;
    }
    if (pattern[i] !== "@" || pattern[i + 1] !== "(") {
      continue;
    }
    let depth = 0;
    let close = -1;
    const parts = [];
    let start = i + 2;
    for (let j = i + 2; j < pattern.length; j += 1) {
      const ch = pattern[j];
      if (ch === "\\") {
        j += 1;
        continue;
      }
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        if (depth === 0) {
          parts.push(pattern.slice(start, j));
          close = j;
          break;
        }
        depth -= 1;
      } else if (ch === "|" && depth === 0) {
        parts.push(pattern.slice(start, j));
        start = j + 1;
      }
    }
    if (close < 0) {
      return [pattern];
    }
    const head = pattern.slice(0, i);
    const tail = pattern.slice(close + 1);
    return parts.flatMap((part) => expandExtglobAlternations(`${head}${part}${tail}`));
  }
  return [pattern];
}

export function expandRegionGlobs(pattern) {
  return expandBraces(pattern).flatMap(expandExtglobAlternations);
}

const hasGlob = (value) => {
  if (GLOB_SYNTAX_RE.test(value)) {
    return true;
  }
  const expanded = expandBraces(value);
  return expanded.length > 1 || expanded[0] !== value;
};
const isExactFile = (pattern) => !hasGlob(pattern);
const wildcardCount = (pattern) => (pattern.match(/[*?[\]]|[@+!]\(/gu) ?? []).length;

function matchingClassChars(inner, limit = CHAR_CLASS_CANDIDATES.length) {
  const classGlob = `[${inner}]`;
  const out = [];
  for (const ch of CHAR_CLASS_CANDIDATES) {
    if (posix.matchesGlob(ch, classGlob)) {
      out.push(ch);
      if (out.length >= limit) {
        break;
      }
    }
  }
  if (out.length === 0) {
    out.push(inner.startsWith("!") || inner.startsWith("^") ? "z" : (inner[0] ?? "x"));
  }
  return out;
}

function representativeCandidates(pattern, limit = 256) {
  const base = expandRegionGlobs(pattern)[0];
  let variants = [base];
  const tokenRe = /\[([^\]]+)\]|\?/gu;
  let match;
  let offset = 0;
  const segments = [];
  while ((match = tokenRe.exec(base)) !== null) {
    const chars = match[1] === undefined ? [...CHAR_CLASS_CANDIDATES].slice(0, limit) : matchingClassChars(match[1], limit);
    segments.push({ literal: base.slice(offset, match.index), chars });
    offset = match.index + match[0].length;
  }
  if (segments.length > 0) {
    segments.push({ literal: base.slice(offset), chars: undefined });
    const charSegs = segments.filter((s) => s.chars !== undefined);
    const maxLen = Math.max(...charSegs.map((s) => s.chars.length));
    const seen = new Set();
    const diagonal = [];
    for (let i = 0; i < Math.min(maxLen, limit); i += 1) {
      let s = "";
      for (const seg of segments) {
        s += seg.literal + (seg.chars === undefined ? "" : seg.chars[i % seg.chars.length]);
      }
      if (!seen.has(s)) {
        seen.add(s);
        diagonal.push(s);
      }
    }
    variants = [""];
    for (const seg of segments) {
      if (seg.chars === undefined) {
        variants = variants.map((v) => v + seg.literal);
      } else {
        const next = [];
        for (const v of variants) {
          for (const ch of seg.chars) {
            next.push(v + seg.literal + ch);
            if (next.length >= limit) {
              break;
            }
          }
          if (next.length >= limit) {
            break;
          }
        }
        variants = next;
      }
    }
    variants = [...diagonal, ...variants.filter((v) => !seen.has(v))].slice(0, limit);
  }
  const out = [];
  for (const token of ["__probe__", "__probe2__"]) {
    for (const v of variants) {
      const candidate = v
        .replace(/\/\*\*$/, `/${token}.ts`)
        .replaceAll("**", token)
        .replaceAll("*", token)
        .replaceAll("?", "x");
      if (!out.includes(candidate)) {
        out.push(candidate);
      }
      if (out.length >= limit) {
        return out;
      }
    }
  }
  return out;
}

export function representative(pattern) {
  return representativeCandidates(pattern, 1)[0];
}

export function resolveRegionScope(scopes, region, excludedRegions = []) {
  const directScope = hasGlob(region)
    ? scopes.find(
        (s) =>
          s.layer !== "absent" && expandRegionGlobs(s.file === true ? s.pattern : `${s.pattern}/**`).includes(region)
      )
    : scopeOf(scopes, region);
  const candidates = hasGlob(region) ? representativeCandidates(region) : [representative(region)];
  const primary = candidates[0];
  const isExcluded = (candidate) => excludedRegions.some((ex) => matchesGlob(candidate, ex));
  if (directScope !== undefined) {
    const valid = candidates.find((candidate) => {
      if (isExcluded(candidate)) {
        return false;
      }
      const owner = scopeOf(scopes, candidate);
      return !(owner !== undefined && owner.file === true && owner !== directScope);
    });
    return { scope: directScope, probe: valid ?? primary };
  }
  const isPartialFileOwner = (candidate) => {
    const owner = scopeOf(scopes, candidate);
    return owner?.file === true && candidates.some((c) => c !== candidate && !posix.matchesGlob(c, owner.pattern));
  };
  const primaryScope = scopeOf(scopes, primary);
  const primaryBlocked = hasGlob(region) && (isExcluded(primary) || isPartialFileOwner(primary));
  if (primaryBlocked) {
    const alt = candidates.find((candidate) => !isExcluded(candidate) && !isPartialFileOwner(candidate));
    if (alt !== undefined) {
      return { scope: scopeOf(scopes, alt), probe: alt };
    }
  }
  return { scope: primaryScope, probe: primary };
}

function isActiveScope(scope) {
  return scope !== undefined && scope.undeclared !== true && scope.layer !== "absent";
}

function scopePriority(scopes, pattern) {
  const { scope: owner } = resolveRegionScope(scopes, pattern);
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

function matchesStaticRuleScope(scope, ruleScope) {
  if (ruleScope === undefined) {
    return true;
  }
  if (ruleScope.packages !== undefined && !ruleScope.packages.includes(scope.packageKey)) {
    return false;
  }
  if (
    ruleScope.kinds !== undefined &&
    (scope.contextKind === undefined || !ruleScope.kinds.includes(scope.contextKind))
  ) {
    return false;
  }
  if (ruleScope.layers !== undefined && (scope.layer === undefined || !ruleScope.layers.includes(scope.layer))) {
    return false;
  }
  if (ruleScope.areas !== undefined && (scope.area === undefined || !ruleScope.areas.includes(scope.area))) {
    return false;
  }
  return true;
}

function intersectSegment(a, b) {
  if (a === "*") {
    return b;
  }
  if (b === "*") {
    return a;
  }
  if (!hasGlob(a)) {
    return a;
  }
  if (!hasGlob(b)) {
    return b;
  }
  return a.replaceAll("*", "").length >= b.replaceAll("*", "").length ? a : b;
}

function segmentsCompatible(a, b) {
  return a === b || matchesGlob(a, b) || matchesGlob(b, a);
}

function intersectPrefix(leftSegs, rightSegs) {
  const limit = Math.min(leftSegs.length, rightSegs.length);
  const merged = [];
  for (let i = 0; i < limit; i += 1) {
    if (!segmentsCompatible(leftSegs[i], rightSegs[i])) {
      return undefined;
    }
    merged.push(intersectSegment(leftSegs[i], rightSegs[i]));
  }
  const rest = leftSegs.length >= rightSegs.length ? leftSegs.slice(limit) : rightSegs.slice(limit);
  return [...merged, ...rest];
}

function activeDirScopes(scopes) {
  return scopes.filter((scope) => isActiveScope(scope) && scope.file !== true);
}

function initSpecializedSet(glob, scopes) {
  const out = new Set();
  if (isActiveScope(scopeOf(scopes, representative(glob)))) {
    out.add(glob);
  }
  return out;
}

function specializeWildcardSegments(glob, scopes) {
  const out = initSpecializedSet(glob, scopes);
  const hasTrailingGlobstar = glob.endsWith("/**");
  const baseGlob = hasTrailingGlobstar ? glob.slice(0, -3) : glob;
  const globSegs = baseGlob.split("/");
  for (const scope of activeDirScopes(scopes)) {
    for (const dir of expandRegionGlobs(scope.pattern)) {
      const dirSegs = dir.split("/");
      if (globSegs.length < dirSegs.length && !hasTrailingGlobstar) {
        continue;
      }
      const combined = intersectPrefix(globSegs, dirSegs);
      if (combined === undefined) {
        continue;
      }
      const joined = combined.join("/");
      out.add(hasTrailingGlobstar ? `${joined}/**` : joined);
    }
  }
  return [...out];
}

function addOverlapSpecializations(out, prefix, tail, dirSegs, scopes) {
  const tailSegs = tail.split("/");
  const prefixSegs = prefix === "" ? [] : prefix.replace(/\/$/, "").split("/");
  const maxOverlap = Math.min(dirSegs.length, tailSegs.length - 1);
  for (let k = 1; k <= maxOverlap; k += 1) {
    const dirSuffix = dirSegs.slice(-k);
    const tailPrefix = tailSegs.slice(0, k);
    if (!dirSuffix.every((seg, idx) => segmentsCompatible(seg, tailPrefix[idx]))) {
      continue;
    }
    const headDirSegs = dirSegs.slice(0, -k);
    if (
      prefixSegs.length > headDirSegs.length ||
      !prefixSegs.every((seg, idx) => segmentsCompatible(seg, headDirSegs[idx]))
    ) {
      continue;
    }
    const mergedHead = [
      ...prefixSegs.map((seg, idx) => intersectSegment(seg, headDirSegs[idx])),
      ...headDirSegs.slice(prefixSegs.length)
    ];
    const overlap = dirSuffix.map((seg, idx) => intersectSegment(seg, tailPrefix[idx]));
    const combined = [...mergedHead, ...overlap, ...tailSegs.slice(k)].join("/");
    const expanded = combined.endsWith("/**") ? specializeWildcardSegments(combined, scopes) : [combined];
    for (const entry of expanded) {
      out.add(entry);
    }
  }
}

function doubleStarSplits(glob) {
  const splits = [];
  for (let idx = glob.indexOf("**/"); idx >= 0; idx = glob.indexOf("**/", idx + 3)) {
    splits.push([glob.slice(0, idx), glob.slice(idx + 3)]);
  }
  return splits;
}

function addGlobstarDirIntersections(out, prefixSegs, dirSegs, globstarIdx, tail) {
  const head = intersectPrefix(prefixSegs.slice(0, globstarIdx), dirSegs.slice(0, globstarIdx));
  if (head === undefined) {
    return;
  }
  if (prefixSegs.length <= globstarIdx) {
    out.add(`${[...head, ...dirSegs.slice(globstarIdx)].join("/")}/**/${tail}`);
    return;
  }
  const extra = prefixSegs.slice(globstarIdx);
  const dirAfter = dirSegs.slice(globstarIdx + 1);
  out.add(`${[...head, ...extra, "**", ...dirAfter].join("/")}/**/${tail}`);
  const maxOverlap = Math.min(extra.length, dirAfter.length);
  for (let k = 1; k <= maxOverlap; k += 1) {
    const extraSuffix = extra.slice(-k);
    const dirPrefix = dirAfter.slice(0, k);
    if (
      extraSuffix.every(
        (seg, idx) => seg !== "**" && dirPrefix[idx] !== "**" && segmentsCompatible(seg, dirPrefix[idx])
      )
    ) {
      const merged = extraSuffix.map((seg, idx) => intersectSegment(seg, dirPrefix[idx]));
      out.add(`${[...head, ...extra.slice(0, -k), ...merged, ...dirAfter.slice(k)].join("/")}/**/${tail}`);
    }
  }
}

function addDoubleStarForDir(out, glob, splits, dir, scopes) {
  const dirSegs = dir.split("/");
  const dirHasGlobstar = dirSegs.includes("**");
  const probe = representative(`${dir}/**`);
  const coversWholeDir = matchesGlob(probe, glob) && matchesGlob(probe.replace(/\.ts$/, ".tsx"), glob);
  for (const [prefix, tail] of splits) {
    if (!dirHasGlobstar) {
      addOverlapSpecializations(out, prefix, tail, dirSegs, scopes);
    }
    if (coversWholeDir) {
      continue;
    }
    if (prefix === "") {
      out.add(`${dir}/**/${tail}`);
      continue;
    }
    const prefixSegs = prefix.replace(/\/$/, "").split("/");
    if (!dirHasGlobstar) {
      const combined = intersectPrefix(prefixSegs, dirSegs);
      if (combined !== undefined) {
        out.add(`${combined.join("/")}/**/${tail}`);
      }
      continue;
    }
    addGlobstarDirIntersections(out, prefixSegs, dirSegs, dirSegs.indexOf("**"), tail);
  }
}

// Specialize cross-directory globs (containing `**/` or wildcard segments that span scopes) against each matching
// active scope so every sub-region inherits its owning scope's rules and sorts after that scope.
function specializeDoubleStar(glob, scopes) {
  const out = initSpecializedSet(glob, scopes);
  const splits = doubleStarSplits(glob);
  for (const scope of activeDirScopes(scopes)) {
    for (const dir of expandRegionGlobs(scope.pattern)) {
      addDoubleStarForDir(out, glob, splits, dir, scopes);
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

function addOrthogonalIntersections(regions, ownScopes, activeScopes) {
  const scopeRootDirs = new Set(
    activeScopes.filter((scope) => scope.file !== true).flatMap((scope) => expandRegionGlobs(scope.pattern))
  );
  const byScope = new Map();
  for (const region of regions) {
    const owner = scopePriority(ownScopes, region);
    if (owner >= ownScopes.length) {
      continue;
    }
    let list = byScope.get(owner);
    if (list === undefined) {
      list = [];
      byScope.set(owner, list);
    }
    list.push(region);
  }
  for (const group of byScope.values()) {
    const dirRegions = group.filter((region) => region.endsWith("/**") && !scopeRootDirs.has(region.slice(0, -3)));
    const dsRegions = group.filter((region) => region.includes("**/"));
    for (const ds of dsRegions) {
      const splits = doubleStarSplits(ds);
      for (const dirRegion of dirRegions) {
        if (dirRegion === ds) {
          continue;
        }
        const dirBase = dirRegion.slice(0, -3);
        if (dirBase !== "" && !dirBase.endsWith("/**")) {
          addDoubleStarForDir(regions, ds, splits, dirBase, ownScopes);
        }
      }
    }
  }
}

export function ruleRegions(manifest, scopes, targetPkg) {
  const pkgEntries =
    targetPkg === undefined
      ? Object.values(manifest.packages)
      : manifest.packages[targetPkg] === undefined
        ? []
        : [manifest.packages[targetPkg]];
  const ownScopes = targetPkg === undefined ? scopes : scopes.filter((scope) => scope.packageKey === targetPkg);
  const specializeFor = (globs, matchingScopes) =>
    globs.flatMap((glob) => expandRegionGlobs(glob).flatMap((expanded) => specializeGlob(expanded, matchingScopes)));
  const locatedGlobs = [
    ...specializeFor(
      [...Object.values(manifest.pinned ?? {}).flat(), ...(manifest.dynamicImportExcept ?? [])],
      ownScopes
    ),
    ...[...(manifest.importNames ?? []), ...(manifest.syntax ?? []), ...(manifest.globals ?? [])].flatMap((rule) =>
      specializeFor(
        scopeGlobs(rule.in),
        ownScopes.filter((scope) => matchesStaticRuleScope(scope, rule.in))
      )
    )
  ];
  const activeScopes = ownScopes.filter((scope) => scope.layer !== "absent");
  const regions = new Set([
    ...pkgEntries.map((pkg) => `${pkgSrc(pkg.folder)}/**`),
    ...pkgEntries.flatMap((pkg) => (pkg.entries ?? []).flatMap((entry) => expandRegionGlobs(entryFileOf(pkg, entry)))),
    ...activeScopes.flatMap((scope) => expandRegionGlobs(scope.file === true ? scope.pattern : `${scope.pattern}/**`)),
    ...locatedGlobs
  ]);
  addOrthogonalIntersections(regions, ownScopes, activeScopes);
  return [...regions].toSorted(compareRegions(ownScopes));
}
