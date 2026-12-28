import { builtinModules } from "node:module";
import { matchesGlob } from "node:path";

import { normalizeExports, normalizeSubpath } from "../../scopes.js";

export const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function matchesAnyPath(filePath, globs) {
  return globs.some((glob) => matchesGlob(filePath, glob));
}

function wildcardPinnedRegex(specifier) {
  return new RegExp(`^${escapeRegExp(specifier).replaceAll("\\*", ".*")}(/.+)?$`);
}

function declaredWildcardCandidates(manifest, pinned, specRegex) {
  const candidates = new Set();
  const consider = (raw) => {
    const clean = raw.endsWith("/**") ? raw.slice(0, -3) : raw;
    if (!clean.includes("*") && specRegex.test(clean)) {
      candidates.add(clean);
    }
  };
  for (const [pkgName, pkgRule] of Object.entries(manifest.packages)) {
    consider(pkgName);
    for (const subpath of Object.keys(normalizeExports(pkgRule.exports) ?? {})) {
      if (subpath !== ".") {
        consider(`${pkgName}/${subpath}`);
      }
    }
    for (const ext of [...pkgRule.external, ...(pkgRule.bundledExternal ?? [])]) {
      consider(ext);
    }
    for (const dep of pkgRule.dependsOn) {
      consider(dep.package);
      for (const subpath of dep.subpaths ?? []) {
        const norm = normalizeSubpath(subpath);
        if (norm !== ".") {
          consider(`${dep.package}/${norm}`);
        }
      }
    }
  }
  for (const key of Object.keys(pinned)) {
    consider(key);
  }
  for (const mod of builtinModules) {
    const bare = mod.startsWith("node:") ? mod.slice(5) : mod;
    consider(bare);
    consider(`node:${bare}`);
  }
  return [...candidates].toSorted((a, b) => a.localeCompare(b));
}

function wildcardBlockedPatterns(manifest, pinned, specifier, allowed, message) {
  const specRegex = wildcardPinnedRegex(specifier);
  const allowedMatches = [...allowed].filter((entry) => specRegex.test(entry));
  if (allowedMatches.length === 0) {
    return [{ regex: `^${escapeRegExp(specifier).replaceAll("\\*", ".*")}(/.+)?$`, message }];
  }
  // Rust regex has no lookahead, so block every declared candidate matching the wildcard except allowed entries.
  const out = [];
  for (const candidate of declaredWildcardCandidates(manifest, pinned, specRegex)) {
    if (
      allowed.has(candidate) ||
      allowedMatches.some((entry) =>
        entry.includes("*") ? wildcardPinnedRegex(entry).test(candidate) : candidate.startsWith(`${entry}/`)
      )
    ) {
      continue;
    }
    const suffix = allowedMatches.some((entry) => entry.startsWith(`${candidate}/`)) ? "$" : "(/.+)?$";
    out.push({ regex: `^${escapeRegExp(candidate)}${suffix}`, message });
  }
  return out;
}

function candidateSubpathsFor(manifest, specifier) {
  const subpaths = new Set();
  for (const subpath of Object.keys(normalizeExports(manifest.packages[specifier]?.exports) ?? {})) {
    if (subpath !== ".") {
      subpaths.add(subpath);
    }
  }
  const prefix = `${specifier}/`;
  for (const pkg of Object.values(manifest.packages)) {
    for (const ext of pkg.external) {
      if (ext.startsWith(prefix)) {
        subpaths.add(ext.slice(prefix.length));
      }
    }
    for (const dep of pkg.dependsOn) {
      if (dep.package !== specifier) {
        continue;
      }
      for (const subpath of dep.subpaths ?? []) {
        const norm = normalizeSubpath(subpath);
        if (norm !== ".") {
          subpaths.add(norm);
        }
      }
    }
  }
  return [...subpaths].toSorted((a, b) => a.localeCompare(b));
}

function subpathBlockedPatterns(manifest, specifier, allowed, message) {
  // Rust regex (used by oxlint) has no lookahead, so block the exact root and any other declared subpaths explicitly.
  const out = [{ regex: `^${escapeRegExp(specifier)}$`, message }];
  const exactBlocked = [];
  const treeBlocked = [];
  for (const subpath of candidateSubpathsFor(manifest, specifier)) {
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
    out.push({ regex: `^${escapeRegExp(specifier)}/(${exactBlocked.map(escapeRegExp).join("|")})$`, message });
  }
  if (treeBlocked.length > 0) {
    out.push({ regex: `^${escapeRegExp(specifier)}/(${treeBlocked.map(escapeRegExp).join("|")})(/.+)?$`, message });
  }
  return out;
}

export function bannedPinnedPatterns(manifest, probe) {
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
    if (specifier.includes("*")) {
      patterns.push(...wildcardBlockedPatterns(manifest, pinned, specifier, allowed, message));
      continue;
    }
    if (![...allowed].some((entry) => entry.startsWith(`${specifier}/`))) {
      patterns.push({ regex: `^${escapeRegExp(specifier)}(/.+)?$`, message });
      continue;
    }
    patterns.push(...subpathBlockedPatterns(manifest, specifier, allowed, message));
  }
  return patterns;
}
