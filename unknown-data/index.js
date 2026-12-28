import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";

import { analyzeSourceFile } from "./analyze.js";
import { runWithTypescriptBackend } from "./backends.js";

const DEFAULT_IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", "tmp", "temp"]);
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const TEST_DIRS = new Set(["test", "tests", "__tests__"]);
const GLOB_META_RE = /[*?[\]{}]/u;

function normalizeRealPath(target) {
  const resolved = resolve(target);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function toPosixRelative(root, target) {
  return relative(root, target).split(sep).join("/");
}

function normalizePattern(raw) {
  return raw.trim().replaceAll("\\", "/").replace(/^\.\//u, "").replace(/\/+$/u, "");
}

function isExcluded(rel, patterns) {
  if (!patterns || patterns.length === 0) {
    return false;
  }
  const segments = rel.split("/");
  for (const raw of patterns) {
    const anchored = raw.trim().replaceAll("\\", "/").startsWith("./");
    const pat = normalizePattern(raw);
    if (!pat) {
      continue;
    }
    if (rel === pat || rel.startsWith(`${pat}/`)) {
      return true;
    }
    if (!anchored && !pat.includes("/") && !GLOB_META_RE.test(pat) && segments.includes(pat)) {
      return true;
    }
    if (posix.matchesGlob(rel, pat)) {
      return true;
    }
  }
  return false;
}

function isTestFile(rel) {
  if (TEST_FILE_RE.test(rel)) {
    return true;
  }
  return rel
    .split("/")
    .slice(0, -1)
    .some((segment) => TEST_DIRS.has(segment));
}

function discoverTsconfigs(root, exclude) {
  const found = [];

  function walk(dir) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      const rel = toPosixRelative(root, fullPath);
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORED_DIRS.has(entry.name) || isExcluded(rel, exclude)) {
          continue;
        }
        walk(fullPath);
      } else if (entry.isFile() && entry.name === "tsconfig.json" && !isExcluded(rel, exclude)) {
        found.push(normalizeRealPath(fullPath));
      }
    }
  }

  walk(root);
  return found.sort((a, b) => a.localeCompare(b));
}

function resolveTsconfigs(root, configured, exclude, problems) {
  if (configured === undefined) {
    const discovered = discoverTsconfigs(root, exclude);
    if (discovered.length === 0) {
      problems.push("no tsconfig.json found");
    }
    return discovered;
  }
  const resolved = [];
  for (const entry of configured) {
    const candidate = resolve(root, entry);
    if (!existsSync(candidate)) {
      const rel = toPosixRelative(root, candidate);
      problems.push(`${rel}: tsconfig file does not exist`);
      continue;
    }
    resolved.push(normalizeRealPath(candidate));
  }
  return resolved;
}

export async function checkUnknownData(options = {}) {
  const root = normalizeRealPath(options.root ?? process.cwd());
  const exclude = options.exclude ?? [];
  const includeTests = options.includeTests ?? false;
  const problems = [];
  const files = [];
  const seenFiles = new Set();
  let exempted = 0;

  const absTsconfigs = resolveTsconfigs(root, options.tsconfigs, exclude, problems);
  if (absTsconfigs.length === 0) {
    return { files, exempted, problems };
  }

  await runWithTypescriptBackend(
    root,
    absTsconfigs,
    (sf, SyntaxKind, classifyTargets) => {
      const normalized = normalizeRealPath(sf.fileName);
      const rel = toPosixRelative(root, normalized);
      if (rel === "" || rel.startsWith("..") || seenFiles.has(rel)) {
        return;
      }
      if (isExcluded(rel, exclude) || (!includeTests && isTestFile(rel))) {
        return;
      }
      seenFiles.add(rel);
      files.push(rel);
      const result = analyzeSourceFile(sf, rel, SyntaxKind, classifyTargets);
      exempted += result.exempted;
      problems.push(...result.problems);
    },
    problems
  );

  return { files, exempted, problems };
}
