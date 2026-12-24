import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix, resolve, sep } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as eq } from "node:util";

import { fmt } from "../vite-plus.js";
import { checkLint, checkPatterns, checkSection, isObj, normPattern } from "./lint.js";

// Snapshot the shared format baseline at module load time so a consumer config that mutates `fmt` in place cannot
// weaken the reference it is checked against.
const BASELINE_FMT = structuredClone(fmt);

const USAGE = "usage: vite-config-policy";
const DEFAULT_IGNORE_DIRS = new Set(["node_modules", ".git", "dist", "coverage"]);
const STANDALONE_RE =
  /^(?:\.oxlintrc(?:\..+)?|oxlint\.config\..+|\.oxfmtrc(?:\..+)?|oxfmt\.config\..+|\.eslintrc(?:\..+)?|eslint\.config\..+|\.eslintignore|\.prettierrc(?:\..+)?|prettier\.config\..+|\.prettierignore)$/u;
const ALT_VITE_RE = /^vite\.config\.(?:js|mjs|cjs|mts|cts)$/u;

const { hasOwn } = Object;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const normRel = (p) => posix.normalize(p.split(sep).join("/")).replace(/^\.\//, "");
const errMsg = (e) => (e instanceof Error ? e.message : String(e));
const j = JSON.stringify;
const isIgnored = (rel, dirs) =>
  dirs.some((d) => (d.includes("/") ? rel === d || rel.startsWith(`${d}/`) : rel.split("/").slice(0, -1).includes(d)));

function isFile(p) {
  try {
    return lstatSync(p).isFile();
  } catch (e) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") {
      return false;
    }
    throw e;
  }
}

function walkDir(dir, relDir, ignores, results) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory() && !DEFAULT_IGNORE_DIRS.has(entry.name) && !isIgnored(`${rel}/_`, ignores)) {
      walkDir(join(dir, entry.name), rel, ignores, results);
    } else if (entry.isFile() && !isIgnored(rel, ignores)) {
      results.push(rel);
    }
  }
}

function listRepoFiles(root, ignoreDirs = [], problems = []) {
  const ignores = ignoreDirs.map((d) => normPattern(d.split(sep).join("/"))).filter(Boolean);
  let output;
  try {
    const opts = {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    };
    output = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], opts);
  } catch (e) {
    const stderr = e?.stderr ? String(e.stderr) : "";
    if (e?.code !== "ENOENT" && !/not a git repository/i.test(stderr)) {
      problems.push(`failed to list repository files with git: ${stderr.trim() || errMsg(e)}`);
      return [];
    }
    const results = [];
    walkDir(root, "", ignores, results);
    return results.toSorted(cmp);
  }
  const files = output.split("\0").filter(Boolean).map(normRel);
  return [...new Set(files.filter((rel) => !isIgnored(rel, ignores) && isFile(join(root, rel))))].toSorted(cmp);
}

function resolveVitePlus(abs, root) {
  for (const a of [abs, join(root, "package.json")]) {
    try {
      return createRequire(a)("vite-plus");
    } catch {
      // Try next resolution anchor or fall back to direct ESM import.
    }
  }
  return undefined;
}

async function tryLoadConfig(root, rel, customLoader, checked, problems) {
  const abs = resolve(root, rel);
  let config;
  try {
    const vp = customLoader === undefined ? resolveVitePlus(abs, root) : undefined;
    if (customLoader !== undefined) {
      config = await customLoader(abs);
    } else if (typeof vp?.resolveConfigFromFile === "function") {
      config = await vp.resolveConfigFromFile(abs);
    } else {
      const exp = (await import(pathToFileURL(abs).href))?.default;
      config = typeof exp === "function" ? await exp({ command: "serve", mode: "development" }) : await exp;
    }
  } catch (e) {
    problems.push(`${rel}: failed to load config: ${errMsg(e)}`);
    return undefined;
  }
  checked.push(rel);
  return isObj(config) ? config : (problems.push(`${rel}: config must export an object`), undefined);
}

function checkFmt(rel, actual, policy, problems) {
  if (!checkSection(rel, "fmt", actual, policy, problems)) {
    return;
  }
  const { ignorePatterns: req, ...style } = BASELINE_FMT;
  const bad = Object.entries(style).filter(([k, e]) => !hasOwn(actual, k) || !eq(actual[k], e));
  const extras = Object.keys(actual).filter((k) => !hasOwn(BASELINE_FMT, k));
  problems.push(
    ...bad.map(([k, e]) => `${rel}: fmt.${k} must match shared baseline (${j(e)})`),
    ...extras.map((k) => `${rel}: fmt.${k} is not allowed; format style must come from baseline`)
  );
  if (checkPatterns(rel, "fmt.ignorePatterns", actual.ignorePatterns, true, problems)) {
    problems.push(
      ...req
        .filter((p) => !actual.ignorePatterns.includes(p))
        .map((p) => `${rel}: fmt.ignorePatterns is missing required pattern ${j(p)}`)
    );
  }
}

const normalizeEntries = (raw) => {
  const entries = Object.entries(raw ?? { "vite.config.ts": { fmt: true, lint: true } }).map(([k, p]) => [
    normRel(k),
    p
  ]);
  return entries.map(([rel, p]) => {
    const fb = rel === "vite.config.ts" || (entries.length === 1 && !rel.includes("/"));
    return [rel, { fmt: p?.fmt ?? fb, lint: p?.lint ?? fb }];
  });
};

async function checkViteConfigPolicy(options = {}) {
  const root = resolve(options.root ?? process.cwd());
  const configured = normalizeEntries(options.configs);
  const configuredSet = new Set(configured.map(([rel]) => rel));
  const problems = [];
  const checked = [];
  const unlisted = [];
  for (const rel of listRepoFiles(root, options.ignoreDirs, problems)) {
    const base = posix.basename(rel);
    if (STANDALONE_RE.test(base)) {
      problems.push(`${rel}: standalone lint/format config is not allowed; configure through vite.config.ts`);
    } else if (ALT_VITE_RE.test(base) && !configuredSet.has(rel)) {
      problems.push(`${rel}: unlisted alternate vite config is not allowed; list it explicitly in configs`);
    } else if (base === "vite.config.ts" && !configuredSet.has(rel)) {
      unlisted.push(rel);
    }
  }
  for (const [rel, policy] of configured) {
    const cfg = isFile(join(root, rel))
      ? await tryLoadConfig(root, rel, options.loadConfig, checked, problems)
      : (problems.push(`${rel}: configured vite config file does not exist`), undefined);
    if (cfg) {
      checkFmt(rel, cfg.fmt, policy.fmt, problems);
      checkLint(rel, cfg.lint, policy.lint, problems);
    }
  }
  for (const rel of unlisted) {
    const cfg = await tryLoadConfig(root, rel, options.loadConfig, checked, problems);
    problems.push(
      ...["lint", "fmt"]
        .filter((k) => cfg?.[k] !== undefined)
        .map((k) => `${rel}: unlisted vite.config.ts must not define ${k}`)
    );
  }
  return { configs: checked, problems };
}

async function runViteConfigPolicy(options, argv = process.argv.slice(2)) {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    console.log(USAGE);
    return 0;
  }
  if (argv.length > 0) {
    console.error(USAGE);
    return 2;
  }
  const { configs, problems } = await checkViteConfigPolicy(options);
  if (problems.length > 0) {
    console.error(["vite-config-policy: failed", ...problems.map((p) => `  - ${p}`)].join("\n"));
    return 1;
  }
  console.log(`vite-config-policy: ok (${configs.length} config${configs.length === 1 ? "" : "s"})`);
  return 0;
}

export { checkViteConfigPolicy, runViteConfigPolicy };
