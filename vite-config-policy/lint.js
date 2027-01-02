import { isDeepStrictEqual as eq } from "node:util";

import { boundaryLint, diffBoundaryLint } from "../boundaries/lint/generate.js";
import { shadcnOverrides } from "../shadcn/index.js";
import { tailwindOverrides, tailwindPlugins } from "../tailwind/index.js";
import { lint } from "../vite-plus.js";

// Snapshot the shared baselines at module load time so a consumer config that mutates the imported objects cannot
// weaken the reference they are checked against.
const BASELINE_LINT = structuredClone(lint);
const BASELINE_TAILWIND_PLUGINS = structuredClone(tailwindPlugins);

const CATCH_ALL_BASE = new Set(["", "*", "**", "**/*", "**/*.*"]);
const WHOLE_SRC_RE = /^(?:\*\*\/)?(?:src|packages|apps)(?:$|\/\*\*?(?:\/\*(?:\.[^./]+)?)?)$/iu;
const ROOT_EXT_RE = /^(?:\*\*?\/)?\*\.([^./]+)$/iu;
const TEST_DIR_RE = /^(?:test|tests|__tests__)$/iu;
const FIXTURE_DIR_RE = /^(?:fixtures|__snapshots__)$/iu;
const TEST_TAG = String.raw`(?:test|spec|\{[^}]*\b(?:test|spec)\b[^}]*\})`;
const TEST_FILE_GLOB_RE = new RegExp(`^\\*+\\.${TEST_TAG}\\.([^./]+)$`, "iu");
const ANY_CODE_FILE_GLOB_RE = new RegExp(`^\\*+(?:\\.${TEST_TAG})?\\.([^./]+)$`, "iu");
const EXT_WILDCARD_RE = /[*?[\]{}]/;
const CODE_EXTS = new Set(["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "*"]);
const ALIAS_MAP = {
  "import-x": "import",
  "jsx-a11y-x": "jsx-a11y",
  jsx_a11y: "jsx-a11y",
  "react-hooks": "react",
  react_hooks: "react"
};
const LOCKED_RULES = new Set(
  (
    "complexity max-lines max-lines-per-function max-depth curly no-unused-vars no-use-before-define " +
    "no-unnecessary-condition no-unsafe-optional-chaining no-unsafe-type-assertion lint-config/no-conditional-undefined-spread lint-config/no-orphan-colocated-test"
  ).split(" ")
);

const { hasOwn } = Object;
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isStrArr = (v) => Array.isArray(v) && v.every((i) => typeof i === "string");
const isNonEmptyStr = (v) => typeof v === "string" && v.trim().length > 0;
const isErr = (c) => c === "error" || c === 2 || (Array.isArray(c) && (c[0] === "error" || c[0] === 2));
const j = JSON.stringify;
const fail = (problems, msg) => (problems.push(msg), false);

const normPattern = (p) => {
  const s = p.trim().replaceAll("\\", "/").replace(/\/+/g, "/");
  return s
    .replace(/^(?:\.\/|\/)+/g, "")
    .replace(/(?:\*\*\/)+\*\*/g, "**")
    .replace(/\/+$/g, "");
};

const splitBraces = (raw) =>
  raw.startsWith("{") && raw.endsWith("}") ? raw.slice(1, -1).split(",") : [raw];

const hasCodeExt = (rawExt) =>
  splitBraces(rawExt.toLowerCase()).some((ext) => {
    const trimmed = ext.trim();
    return EXT_WILDCARD_RE.test(trimmed) || CODE_EXTS.has(trimmed);
  });

function isCatchAll(pattern, allowNonCode) {
  const norm = normPattern(pattern);
  if (CATCH_ALL_BASE.has(norm) || WHOLE_SRC_RE.test(norm)) {
    return true;
  }
  const m = ROOT_EXT_RE.exec(norm);
  return m && allowNonCode ? hasCodeExt(m[1]) : Boolean(m);
}

const isTestDirSegment = (seg) => splitBraces(seg).some((part) => TEST_DIR_RE.test(part.trim()));

function isTestExclusion(pattern) {
  const trimmed = pattern.trim();
  const norm = trimmed.startsWith("!") ? "" : normPattern(trimmed);
  if (norm === "") {
    return false;
  }
  const segs = norm.split("/");
  if (segs.slice(0, -1).some((seg) => FIXTURE_DIR_RE.test(seg))) {
    return false;
  }
  const fileMatch = TEST_FILE_GLOB_RE.exec(segs.at(-1) ?? "");
  if (fileMatch && hasCodeExt(fileMatch[1])) {
    return true;
  }
  for (let i = 0; i < segs.length; i += 1) {
    if (!isTestDirSegment(segs[i])) {
      continue;
    }
    const tail = segs.slice(i + 1);
    if (tail.length === 0) {
      return true;
    }
    if (!tail.slice(0, -1).every((seg) => seg === "*" || seg === "**")) {
      continue;
    }
    const tailLast = tail.at(-1) ?? "";
    const codeMatch = ANY_CODE_FILE_GLOB_RE.exec(tailLast);
    if (tailLast === "*" || tailLast === "**" || (codeMatch && hasCodeExt(codeMatch[1]))) {
      return true;
    }
  }
  return false;
}

function canonicalRule(name) {
  const unwrapped = name.replace(/^@typescript-eslint\/eslint-plugin\//u, "typescript/");
  const noPlugin = unwrapped.includes("/") ? unwrapped.replace(/^eslint-plugin-/u, "") : unwrapped;
  const s = noPlugin
    .replace(/^eslint\//u, "")
    .replace(/^(?:@typescript-eslint|typescript[-_]eslint)\//u, "typescript/");
  const i = s.indexOf("/");
  const p = i === -1 ? "" : s.slice(0, i);
  const res = hasOwn(ALIAS_MAP, p) ? `${ALIAS_MAP[p]}/${s.slice(i + 1)}` : s;
  const ts = res.startsWith("typescript/") ? res.slice(11) : "";
  return ts && (hasOwn(BASELINE_LINT.rules, ts) || LOCKED_RULES.has(ts) || ts === "no-restricted-imports") ? ts : res;
}

const checkSection = (rel, name, actual, policy, problems) =>
  policy === false
    ? (actual !== undefined && problems.push(`${rel}: ${name} must be omitted (policy sets ${name}: false)`), false)
    : isObj(actual) || fail(problems, `${rel}: ${name} must be an object matching the shared baseline`);

const checkPatterns = (rel, label, patterns, allowNonCode, problems) => {
  if (!isStrArr(patterns)) {
    return fail(problems, `${rel}: ${label} must be an array of strings`);
  }
  const bad = patterns.filter((p) => isCatchAll(p, allowNonCode));
  problems.push(...bad.map((p) => `${rel}: ${label} must not include catch-all pattern ${j(p)}`));
  return true;
};

const checkLintIgnorePatterns = (rel, label, patterns, problems) => {
  if (!isStrArr(patterns)) {
    return fail(problems, `${rel}: ${label} must be an array of strings`);
  }
  for (const p of patterns) {
    if (isCatchAll(p, true)) {
      problems.push(`${rel}: ${label} must not include catch-all pattern ${j(p)}`);
    } else if (isTestExclusion(p)) {
      problems.push(`${rel}: ${label} must not exclude test files or directories (${j(p)})`);
    }
  }
  return true;
};

const requireStrings = (rel, label, val, problems) =>
  (Array.isArray(val) && val.length > 0 && val.every(isNonEmptyStr)) ||
  fail(problems, `${rel}: ${label} must be a non-empty array of strings`);

function normalizeLocalRestricted(rel, local, problems) {
  if (!isErr(local) || !Array.isArray(local)) {
    return undefined;
  }
  if (local.length === 1 || local[1] === undefined) {
    return [local[0], {}];
  }
  if (isObj(local[1]) && (local[1].patterns === undefined || Array.isArray(local[1].patterns))) {
    return local;
  }
  problems.push(
    `${rel}: lint.rules["no-restricted-imports"] options must be an object with an optional patterns array`
  );
  return undefined;
}

function buildExpectedLint(rel, policy, actual, problems) {
  const tw = policy !== true && policy.tailwind;
  const sh = policy !== true && policy.shadcn;
  const local =
    sh && isObj(actual.rules)
      ? normalizeLocalRestricted(rel, actual.rules["no-restricted-imports"], problems)
      : undefined;
  return {
    ...BASELINE_LINT,
    jsPlugins: [...BASELINE_LINT.jsPlugins, ...(tw ? BASELINE_TAILWIND_PLUGINS : [])],
    overrides: [
      ...BASELINE_LINT.overrides,
      ...(tw ? tailwindOverrides(tw) : []),
      ...(sh ? shadcnOverrides(sh, local) : [])
    ]
  };
}

function validateAllowEntry(rel, index, entry, problems) {
  const pre = `${rel}: allowOverrides[${index}]`;
  const start = problems.length;
  if (!isObj(entry)) {
    problems.push(`${pre} must be an object`);
    return undefined;
  }
  if (!isNonEmptyStr(entry.reason)) {
    problems.push(`${pre}.reason must be a non-empty string`);
  }
  if (requireStrings(rel, `allowOverrides[${index}].files`, entry.files, problems)) {
    checkPatterns(rel, `allowOverrides[${index}].files`, entry.files, false, problems);
  }
  if (entry.excludeFiles !== undefined && !isStrArr(entry.excludeFiles)) {
    problems.push(`${pre}.excludeFiles must be an array of strings`);
  }
  if (requireStrings(rel, `allowOverrides[${index}].rules`, entry.rules, problems)) {
    const locked = entry.rules.filter((r) => LOCKED_RULES.has(canonicalRule(r)));
    problems.push(...locked.map((r) => `${pre}.rules must not include locked rule ${j(r)}`));
  }
  return problems.length > start
    ? undefined
    : { ...entry, index, normRules: entry.rules.map(canonicalRule), used: new Set() };
}

function checkLintRules(rel, actual, expected, problems) {
  if (!isObj(actual)) {
    problems.push(`${rel}: lint.rules must be an object`);
    return;
  }
  problems.push(
    ...Object.keys(expected)
      .filter((n) => !hasOwn(actual, n))
      .map((n) => `${rel}: lint.rules is missing required rule ${j(n)}`)
  );
  for (const [raw, cfg] of Object.entries(actual)) {
    const norm = canonicalRule(raw);
    const base = hasOwn(expected, norm);
    const msg =
      base && raw !== norm
        ? `must not alias baseline rule ${j(norm)}`
        : base && !eq(cfg, expected[norm])
          ? `must match baseline ${j(expected[norm])}`
          : !base && !isErr(cfg)
            ? `must use severity "error"`
            : "";
    if (msg) {
      problems.push(`${rel}: lint.rules[${j(raw)}] ${msg}`);
    }
  }
}

function checkExtraOverride(rel, i, ov, expRules, protRules, allowed, problems) {
  if (!isObj(ov) || (ov.rules !== undefined && !isObj(ov.rules))) {
    problems.push(`${rel}: lint.overrides[${i}] must be an object with an optional rules object`);
    return;
  }
  for (const [name, cfg] of Object.entries(ov.rules ?? {})) {
    const norm = canonicalRule(name);
    const prot = protRules.get(norm);
    const ok = hasOwn(expRules, norm)
      ? eq(cfg, expRules[norm])
      : prot
        ? prot.some((e) => eq(cfg, e))
        : isErr(cfg) && !LOCKED_RULES.has(norm);
    if (ok) {
      continue;
    }
    const match = allowed.find(
      (e) => eq(e.files, ov.files) && eq(e.excludeFiles, ov.excludeFiles) && e.normRules.includes(norm)
    );
    if (match) {
      match.used.add(norm);
    } else {
      problems.push(
        `${rel}: lint.overrides[${i}] rule ${j(name)} (${j(cfg)}) is not allowed without a matching allowOverrides entry`
      );
    }
  }
}

function checkLintOverrides(rel, actual, exp, bndDiff, allowOverrides, problems) {
  const allowed = Array.isArray(allowOverrides)
    ? allowOverrides.map((e, i) => validateAllowEntry(rel, i, e, problems)).filter(Boolean)
    : (allowOverrides !== undefined && problems.push(`${rel}: allowOverrides must be an array`), []);
  const tailLen = bndDiff ? bndDiff.expectedOverrideCount : 0;
  if (!Array.isArray(actual) || actual.length < exp.overrides.length + tailLen) {
    problems.push(
      `${rel}: lint.overrides must include all ${exp.overrides.length} baseline overrides${bndDiff ? ` followed by all ${tailLen} boundary overrides` : ""}`
    );
    return;
  }
  exp.overrides.forEach(
    (e, i) => !eq(actual[i], e) && problems.push(`${rel}: lint.overrides[${i}] must match shared baseline`)
  );
  if (bndDiff) {
    for (const idx of bndDiff.mismatchedOverrides) {
      problems.push(`${rel}: lint.overrides[${idx}] must match generated boundary overrides at the tail`);
    }
  }
  const prot = new Map();
  for (const ov of exp.overrides) {
    for (const [n, c] of Object.entries(ov.rules ?? {})) {
      if (isErr(c)) {
        prot.set(canonicalRule(n), [...(prot.get(canonicalRule(n)) ?? []), c]);
      }
    }
  }
  const midEnd = bndDiff ? actual.length - tailLen : actual.length;
  actual
    .slice(exp.overrides.length, midEnd)
    .forEach((ov, k) => checkExtraOverride(rel, exp.overrides.length + k, ov, exp.rules, prot, allowed, problems));
  problems.push(
    ...allowed.flatMap((e) => {
      const unused = e.rules.filter((r) => !e.used.has(canonicalRule(r)));
      return unused.length > 0 ? [`${rel}: stale allowOverrides entry #${e.index} (${j(unused)})`] : [];
    })
  );
}

function checkLint(rel, actual, policy, problems) {
  if (!checkSection(rel, "lint", actual, policy, problems)) {
    return;
  }
  if (actual.extends !== undefined) {
    problems.push(`${rel}: lint.extends is not allowed; compose through defineLint instead`);
  }
  const exp = buildExpectedLint(rel, policy, actual, problems);
  const bnd = policy !== true && policy.boundaries ? boundaryLint(policy.boundaries) : undefined;
  const bndDiff = bnd ? diffBoundaryLint(actual, bnd) : undefined;
  const badMeta = ["categories", "options"].filter((k) => !eq(actual[k], exp[k]));
  const miss = isStrArr(actual.plugins) ? exp.plugins.filter((p) => !actual.plugins.includes(p)) : undefined;
  problems.push(
    ...badMeta.map((k) => `${rel}: lint.${k} must match shared baseline ${j(exp[k])}`),
    ...(miss
      ? miss.map((p) => `${rel}: lint.plugins is missing ${j(p)}`)
      : [`${rel}: lint.plugins must be an array of strings`])
  );
  if (!Array.isArray(actual.jsPlugins) || exp.jsPlugins.some((p, i) => !eq(actual.jsPlugins[i], p))) {
    problems.push(`${rel}: lint.jsPlugins must start with the shared baseline entries in order`);
  }
  if (bndDiff) {
    for (const plugin of bndDiff.missingPlugins) {
      problems.push(`${rel}: lint.jsPlugins is missing boundary plugin ${j(plugin)}`);
    }
    for (const k of bndDiff.mismatchedSettings) {
      problems.push(`${rel}: lint.settings[${j(k)}] must match generated boundary settings`);
    }
    for (const k of bndDiff.extraSettings) {
      problems.push(`${rel}: lint.settings[${j(k)}] is not allowed when boundaries is enabled`);
    }
  }
  if (actual.ignorePatterns !== undefined) {
    checkLintIgnorePatterns(rel, "lint.ignorePatterns", actual.ignorePatterns, problems);
  }
  if (actual.exclude !== undefined) {
    checkLintIgnorePatterns(rel, "lint.exclude", actual.exclude, problems);
  }
  checkLintRules(rel, actual.rules, exp.rules, problems);
  checkLintOverrides(
    rel,
    actual.overrides,
    exp,
    bndDiff,
    policy === true ? undefined : policy.allowOverrides,
    problems
  );
}

export { checkLint, checkPatterns, checkSection, isObj, normPattern };
