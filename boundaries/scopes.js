import { matchesGlob, posix } from "node:path";

/** Normalize a relative POSIX path (resolves `./`, `//`, `\\`, trims outer slashes; `"."` -> `""`). */
export function normalizeRelPath(value) {
  if (typeof value !== "string") {
    return "";
  }
  const normalized = posix.normalize(value.replaceAll("\\", "/")).replace(/^\/+|\/+$/g, "");
  return normalized === "." ? "" : normalized;
}

function expandRangeBody(body) {
  const numMatch = /^(-?\d+)\.\.(-?\d+)$/u.exec(body);
  if (numMatch !== null) {
    const rawStart = numMatch[1];
    const rawEnd = numMatch[2];
    const start = Number(rawStart);
    const end = Number(rawEnd);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || Math.abs(end - start) > 256) {
      return undefined;
    }
    const padded = /^(-?)0\d/u.test(rawStart) || /^(-?)0\d/u.test(rawEnd);
    const width = padded ? Math.max(rawStart.length, rawEnd.length) : 0;
    const fmt = (n) =>
      width > 0
        ? n < 0
          ? `-${String(-n).padStart(Math.max(0, width - 1), "0")}`
          : String(n).padStart(width, "0")
        : String(n);
    const step = start <= end ? 1 : -1;
    const out = [];
    for (let n = start; step > 0 ? n <= end : n >= end; n += step) {
      out.push(fmt(n));
    }
    return out;
  }
  const charMatch = /^([A-Za-z])\.\.([A-Za-z])$/u.exec(body);
  if (charMatch !== null) {
    const startCode = charMatch[1].charCodeAt(0);
    const endCode = charMatch[2].charCodeAt(0);
    const sameCase =
      (startCode >= 65 && startCode <= 90 && endCode >= 65 && endCode <= 90) ||
      (startCode >= 97 && startCode <= 122 && endCode >= 97 && endCode <= 122);
    if (!sameCase || Math.abs(endCode - startCode) > 26) {
      return undefined;
    }
    const step = startCode <= endCode ? 1 : -1;
    const out = [];
    for (let c = startCode; step > 0 ? c <= endCode : c >= endCode; c += step) {
      out.push(String.fromCharCode(c));
    }
    return out;
  }
  return undefined;
}

/** Expand comma-containing `{a,b}` and `{start..end}` brace groups while preserving non-alternating braces like `{$id}`. */
export function expandBraces(pattern) {
  let cursor = 0;
  while (cursor < pattern.length) {
    const open = pattern.indexOf("{", cursor);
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
    if (close < 0) {
      return [pattern];
    }
    if (parts.length <= 1) {
      const rangeParts = parts.length === 1 ? expandRangeBody(parts[0]) : undefined;
      if (rangeParts !== undefined) {
        const head = pattern.slice(0, open);
        const tail = pattern.slice(close + 1);
        return rangeParts.flatMap((part) => expandBraces(`${head}${part}${tail}`));
      }
      cursor = close + 1;
      continue;
    }
    const head = pattern.slice(0, open);
    const tail = pattern.slice(close + 1);
    return parts.flatMap((part) => expandBraces(`${head}${part}${tail}`));
  }
  return [pattern];
}

/** Join non-empty POSIX path segments without a leading `./` or `/`. */
export function joinPosix(...parts) {
  return parts
    .map((part) => part.replace(/^\/+|\/+$/g, ""))
    .filter((part) => part !== "" && part !== ".")
    .join("/");
}

export function pkgDir(folder) {
  return normalizeRelPath(folder);
}

export function pkgSrc(folder) {
  return joinPosix(pkgDir(folder), "src");
}

export function normalizeSubpath(subpath) {
  if (subpath === "." || subpath === "./") {
    return ".";
  }
  return subpath.replace(/^\.\//, "").replace(/\/+$/, "");
}

export function normalizeExports(exportsMap) {
  if (exportsMap === undefined) {
    return undefined;
  }
  return Object.fromEntries(Object.entries(exportsMap).map(([subpath, kind]) => [normalizeSubpath(subpath), kind]));
}

export function isFilePattern(pattern) {
  return expandBraces(pattern).every((part) => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(part));
}

export function isRootContext(rule) {
  return rule.directory === ".";
}

export function hasContextFacade(rule) {
  return !isRootContext(rule) && rule.entry !== false;
}

export function contextFacadeFile(rule) {
  return typeof rule.entry === "string" ? rule.entry : "public.ts";
}

export function contextDirectory(pkgRule, contextName, rule) {
  const directory = normalizeRelPath(rule.directory ?? contextName);
  return directory === "" ? pkgSrc(pkgRule.folder) : joinPosix(pkgSrc(pkgRule.folder), directory);
}

export const packageBaseName = (specifier) =>
  specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : (specifier.split("/")[0] ?? specifier);

export function normalizeHiddenEntry(packages, specifier) {
  if (Object.hasOwn(packages, specifier)) {
    return { package: specifier, subpath: undefined };
  }
  const base = packageBaseName(specifier);
  if (specifier.length > base.length && specifier.startsWith(`${base}/`)) {
    return { package: base, subpath: normalizeSubpath(specifier.slice(base.length + 1)) };
  }
  return { package: base, subpath: undefined };
}

export function normalizeWorkspaceGrant(entry) {
  if (typeof entry === "string") {
    return { package: entry, subpaths: undefined, kind: "value" };
  }
  return {
    package: entry.package,
    subpaths: entry.subpaths?.map(normalizeSubpath),
    kind: entry.kind ?? "value"
  };
}

export const elementType = (pkgName, name) => `${pkgName}:${name}`;
export const contextType = (pkgName, contextName, layer) => `${pkgName}:${contextName}:${layer}`;

export function contextPublicTargets(manifest, pkgName, pkgRule, ctxName) {
  const ctxRule = pkgRule.contexts[ctxName];
  if (ctxRule === undefined) {
    return [];
  }
  if (!hasContextFacade(ctxRule)) {
    return (manifest.kinds[ctxRule.kind] ?? []).map((layer) => contextType(pkgName, ctxName, layer));
  }
  return [contextType(pkgName, ctxName, "public")];
}

export const TEST_FILES = ["**/*.{test,spec}.*"];

export const sourceFilesOf = (manifest) =>
  Object.values(manifest.packages).map((pkg) => `${pkgSrc(pkg.folder)}/**/*.{ts,tsx}`);

export const declarationFilesOf = (manifest) =>
  Object.values(manifest.packages).map((pkg) => `${pkgSrc(pkg.folder)}/**/*.d.ts`);

export const nonTsSourceFilesOf = (manifest) =>
  Object.values(manifest.packages).map((pkg) => `${pkgSrc(pkg.folder)}/**/*.{d.ts,js,jsx,mjs,cjs,mts,cts}`);

export function entryFileOf(pkgRule, entry) {
  return joinPosix(pkgDir(pkgRule.folder), normalizeRelPath(entry.file));
}

export function entryFilesOf(manifest) {
  return Object.values(manifest.packages).flatMap((pkg) => (pkg.entries ?? []).map((entry) => entryFileOf(pkg, entry)));
}

const literalLength = (pattern) => pattern.replace(/\{[^{}]*\}/g, "").replaceAll("*", "").length;

/** Order layers so nested and concrete paths match before parent paths, wildcard `*` next, and flat `.` last. */
export function sortedLayers(layers) {
  const rank = (path) => (path === "" ? 2 : path === "*" ? 1 : 0);
  return Object.entries(layers).toSorted(([, left], [, right]) => {
    const leftPath = normalizeRelPath(left.path);
    const rightPath = normalizeRelPath(right.path);
    const rankDiff = rank(leftPath) - rank(rightPath);
    if (rankDiff !== 0) {
      return rankDiff;
    }
    const segDiff = rightPath.split("/").length - leftPath.split("/").length;
    if (segDiff !== 0) {
      return segDiff;
    }
    const litDiff = literalLength(rightPath) - literalLength(leftPath);
    if (litDiff !== 0) {
      return litDiff;
    }
    return leftPath.localeCompare(rightPath);
  });
}

function areaPatternOf(pkgRule, areaRule) {
  if (areaRule.path === undefined) {
    return { file: true, pattern: "" };
  }
  const normArea = normalizeRelPath(areaRule.path);
  const file = isFilePattern(normArea);
  const pattern = file
    ? joinPosix(pkgDir(pkgRule.folder), normArea)
    : joinPosix(pkgDir(pkgRule.folder), normArea.replace(/\/\*\*$/, ""));
  return { file, pattern };
}

function sortAreaEntries(pkgRule) {
  return Object.entries(pkgRule.areas ?? {}).toSorted(([, leftRule], [, rightRule]) => {
    const left = areaPatternOf(pkgRule, leftRule);
    const right = areaPatternOf(pkgRule, rightRule);
    if (left.file !== right.file) {
      return left.file ? -1 : 1;
    }
    const leftNorm = normalizeRelPath(leftRule.path);
    const rightNorm = normalizeRelPath(rightRule.path);
    const leftCatchAll = leftNorm === "src" || leftNorm === "src/**" ? 1 : 0;
    const rightCatchAll = rightNorm === "src" || rightNorm === "src/**" ? 1 : 0;
    if (leftCatchAll !== rightCatchAll) {
      return leftCatchAll - rightCatchAll;
    }
    const litDiff = literalLength(right.pattern) - literalLength(left.pattern);
    if (litDiff !== 0) {
      return litDiff;
    }
    return left.pattern.localeCompare(right.pattern);
  });
}

function rootContextLayerTypes(manifest, pkgName, pkgRule) {
  return Object.entries(pkgRule.contexts).flatMap(([ctxName, ctxRule]) => {
    if (!isRootContext(ctxRule)) {
      return [];
    }
    return (manifest.kinds[ctxRule.kind] ?? []).map((layer) => contextType(pkgName, ctxName, layer));
  });
}

function nonRootContextPublicTypes(manifest, pkgName, pkgRule) {
  return Object.entries(pkgRule.contexts)
    .filter(([, ctxRule]) => !isRootContext(ctxRule))
    .flatMap(([ctxName]) => contextPublicTargets(manifest, pkgName, pkgRule, ctxName));
}

function resolveAreaImports(manifest, pkgName, pkgRule, areaRule) {
  return areaRule.imports.flatMap((target) => {
    if (!target.startsWith("context:")) {
      return [elementType(pkgName, target)];
    }
    const ctxName = target.slice("context:".length);
    return contextPublicTargets(manifest, pkgName, pkgRule, ctxName);
  });
}

/**
 * Compute absent fixed-path layers for a kind, grouping aliases by normalized physical path so that:
 * - if any active layer in `kindLayers` claims a path, no absent scope is emitted for that path;
 * - otherwise, if at least one layer at that path does not opt out via `kindGated: false`, one absent scope is emitted.
 */
export function absentLayersForKind(orderedLayers, kindLayers) {
  const activePaths = new Set(
    orderedLayers
      .filter(([name]) => kindLayers.includes(name))
      .flatMap(([, rule]) => expandBraces(rule.path).map(normalizeRelPath))
  );
  const byPath = new Map();
  for (const [name, rule] of orderedLayers) {
    const rawNorm = normalizeRelPath(rule.path);
    if (rawNorm.includes("*") || rawNorm === "") {
      continue;
    }
    for (const expanded of expandBraces(rawNorm)) {
      const normPath = normalizeRelPath(expanded);
      if (normPath === "" || activePaths.has(normPath)) {
        continue;
      }
      if (!byPath.has(normPath)) {
        byPath.set(normPath, []);
      }
      byPath.get(normPath).push([name, rule, normPath]);
    }
  }
  const result = [];
  for (const [normPath, entries] of byPath) {
    const gated = entries.find(([, rule]) => rule.kindGated !== false);
    if (gated !== undefined) {
      result.push([gated[0], { ...gated[1], path: normPath }]);
    }
  }
  return result;
}

function buildContextScopes(manifest, pkgName, pkgRule, orderedLayers) {
  return Object.entries(pkgRule.contexts).flatMap(([ctxName, ctxRule]) => {
    const kindLayers = manifest.kinds[ctxRule.kind] ?? [];
    const activeLayers = orderedLayers.filter(([name]) => kindLayers.includes(name));
    const hasWildcardLayer = activeLayers.some(([, rule]) => normalizeRelPath(rule.path) === "*");
    const contextRoot = contextDirectory(pkgRule, ctxName, ctxRule);

    // Absent layer scopes come first so a forbidden layer directory inside an extension area (at any depth)
    // matches [context-kind] instead of the enclosing `*` layer.
    const absentScopes = absentLayersForKind(orderedLayers, kindLayers).map(([name, rule]) => ({
      packageKey: pkgName,
      type: contextType(pkgName, ctxName, name),
      pattern: hasWildcardLayer ? `${contextRoot}/**/${rule.path}` : `${contextRoot}/${rule.path}`,
      file: false,
      context: ctxName,
      contextKind: ctxRule.kind,
      layer: "absent",
      layerName: name,
      layerPath: rule.path,
      imports: [],
      external: false,
      workspace: "none",
      hidden: [],
      nodeBuiltins: false
    }));

    const publicScope = hasContextFacade(ctxRule)
      ? [
          {
            packageKey: pkgName,
            type: contextType(pkgName, ctxName, "public"),
            pattern: joinPosix(contextRoot, normalizeRelPath(contextFacadeFile(ctxRule))),
            file: true,
            context: ctxName,
            contextKind: ctxRule.kind,
            layer: "public",
            imports: activeLayers.map(([name]) => contextType(pkgName, ctxName, name)),
            external: false,
            workspace: "none",
            hidden: [],
            upstream: "value",
            nodeBuiltins: false
          }
        ]
      : [];

    const layerScopes = activeLayers.map(([name, rule]) => ({
      packageKey: pkgName,
      type: contextType(pkgName, ctxName, name),
      pattern: normalizeRelPath(rule.path) === "" ? contextRoot : joinPosix(contextRoot, normalizeRelPath(rule.path)),
      file: false,
      context: ctxName,
      contextKind: ctxRule.kind,
      layer: name,
      imports: rule.imports.flatMap((target) => {
        if (target.startsWith("area:")) {
          const areaName = target.slice("area:".length);
          return Object.hasOwn(pkgRule.areas ?? {}, areaName) ? [elementType(pkgName, areaName)] : [];
        }
        return kindLayers.includes(target) ? [contextType(pkgName, ctxName, target)] : [];
      }),
      external: rule.external,
      workspace: rule.workspace,
      hidden: rule.hidden ?? [],
      upstream: rule.upstream,
      nodeBuiltins: rule.nodeBuiltins
    }));

    return [...absentScopes, ...publicScope, ...layerScopes];
  });
}

function buildPackageScopes(manifest, pkgName, pkgRule, orderedLayers) {
  const base = pkgSrc(pkgRule.folder);
  const entryMap = new Map((pkgRule.entries ?? []).map((entry) => [entryFileOf(pkgRule, entry), entry]));
  const contextScopes = buildContextScopes(manifest, pkgName, pkgRule, orderedLayers);
  const rootLayers = rootContextLayerTypes(manifest, pkgName, pkgRule);
  const publicTypes = nonRootContextPublicTypes(manifest, pkgName, pkgRule);
  const entryAreaRule = pkgRule.areas?.entry;
  const hasContexts = Object.keys(pkgRule.contexts).length > 0;
  const hasSrcArea = pkgRule.areas?.src !== undefined;

  const areaEntries = sortAreaEntries(pkgRule);
  const coveredEntryFiles = new Set();
  const areaScopes = areaEntries.flatMap(([areaName, areaRule]) => {
    const { file, pattern } = areaPatternOf(pkgRule, areaRule);
    if (areaName === "entry" && entryMap.size > 0 && (areaRule.path === undefined || !entryMap.has(pattern))) {
      return [];
    }
    const entryRule = entryMap.get(pattern);
    if (entryRule !== undefined) {
      coveredEntryFiles.add(pattern);
    }
    const imports = resolveAreaImports(manifest, pkgName, pkgRule, areaRule);
    return [
      {
        packageKey: pkgName,
        type: elementType(pkgName, areaName),
        pattern,
        file,
        area: areaName,
        imports: areaName === "entry" ? [...new Set([...imports, ...rootLayers])] : imports,
        external: areaRule.external,
        workspace: areaRule.workspace,
        hidden: [],
        nodeBuiltins: areaRule.nodeBuiltins,
        localImports: areaRule.localImports,
        isEntry: entryRule !== undefined,
        entryRule
      }
    ];
  });

  const entryScopes = [...entryMap.entries()]
    .filter(([filePath]) => !coveredEntryFiles.has(filePath))
    .map(([filePath, entryRule]) => {
      if (entryAreaRule !== undefined) {
        return {
          packageKey: pkgName,
          type: elementType(pkgName, "entry"),
          pattern: filePath,
          file: true,
          area: "entry",
          imports: [...new Set([...resolveAreaImports(manifest, pkgName, pkgRule, entryAreaRule), ...rootLayers])],
          external: entryAreaRule.external,
          workspace: entryAreaRule.workspace,
          hidden: [],
          nodeBuiltins: entryAreaRule.nodeBuiltins,
          localImports: entryAreaRule.localImports,
          isEntry: true,
          entryRule
        };
      }
      return {
        packageKey: pkgName,
        type: elementType(pkgName, "entry"),
        pattern: filePath,
        file: true,
        area: "entry",
        imports: [
          ...new Set([
            ...rootLayers,
            ...publicTypes,
            ...(!hasContexts && hasSrcArea ? [elementType(pkgName, "src")] : [])
          ])
        ],
        external: false,
        workspace: "none",
        hidden: [],
        nodeBuiltins: false,
        localImports: undefined,
        isEntry: true,
        entryRule
      };
    });

  const fallback = {
    packageKey: pkgName,
    type: elementType(pkgName, "src"),
    pattern: base,
    file: false,
    imports: [],
    external: false,
    workspace: "none",
    hidden: [],
    nodeBuiltins: false,
    undeclared: true
  };

  // File-level areas precede context scopes so exact entry/shell files are never shadowed by flat (`.`) contexts.
  const fileAreaScopes = areaScopes.filter((scope) => scope.file === true);
  const dirAreaScopes = areaScopes.filter((scope) => scope.file !== true);
  return [...entryScopes, ...fileAreaScopes, ...contextScopes, ...dirAreaScopes, fallback];
}

export function buildScopes(manifest) {
  const orderedLayers = sortedLayers(manifest.layers);
  return Object.entries(manifest.packages).flatMap(([pkgName, pkgRule]) =>
    buildPackageScopes(manifest, pkgName, pkgRule, orderedLayers)
  );
}

const DEFAULT_TEST_DIRS = ["test", "tests", "__tests__"];
const TEST_CODE_EXTS = "{ts,tsx,mts,cts,js,jsx,mjs,cjs}";
const INVALID_TEST_DIR_RE = /^(?:\/|[A-Za-z]:)|[*?[\]{}()!]/u;

export const ROOT_TEST_ELEMENT = "__test__:__root__";
export const testElementType = (pkgName) => `__test__:${pkgName}`;
export const hasRootPackage = (manifest) => Object.values(manifest.packages).some((pkg) => pkgDir(pkg.folder) === "");
export const targetPackagesOf = (manifest, targetPkg) =>
  targetPkg === undefined
    ? Object.entries(manifest.packages)
    : Object.hasOwn(manifest.packages, targetPkg)
      ? [[targetPkg, manifest.packages[targetPkg]]]
      : [];

const isValidExclude = (v) => typeof v === "string" && v.trim() !== "" && normalizeRelPath(v.trim()) !== "";
const isValidTestDir = (v) => {
  if (typeof v !== "string" || v.trim() === "") {
    return false;
  }
  const raw = v.replaceAll("\\", "/").trim();
  const norm = normalizeRelPath(raw);
  return !INVALID_TEST_DIR_RE.test(raw) && !raw.split("/").includes("..") && norm !== "" && norm !== "src" && !norm.startsWith("src/");
};
const uniqueNorm = (list, ok) => [...new Set(list.filter(ok).map((item) => normalizeRelPath(item.trim())))];

/** Normalized `testBoundaries` config (`{ testDirs, exclude }`), or `undefined` when off (default). */
export function testBoundaryConfig(manifest) {
  const raw = manifest.testBoundaries;
  if (!raw || (raw !== true && (typeof raw !== "object" || Array.isArray(raw)))) {
    return undefined;
  }
  return raw === true
    ? { testDirs: [...DEFAULT_TEST_DIRS], exclude: [] }
    : {
        testDirs: Array.isArray(raw.testDirs) ? uniqueNorm(raw.testDirs, isValidTestDir) : [...DEFAULT_TEST_DIRS],
        exclude: Array.isArray(raw.exclude) ? uniqueNorm(raw.exclude, isValidExclude) : []
      };
}

export function validateTestBoundaries(manifest, problems) {
  const raw = manifest.testBoundaries;
  if (raw === undefined || typeof raw === "boolean") {
    return;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    problems.push("testBoundaries: must be a boolean or options object");
    return;
  }
  if (raw.testDirs !== undefined) {
    if (!Array.isArray(raw.testDirs) || raw.testDirs.length === 0) {
      problems.push("testBoundaries.testDirs: must be a non-empty array of relative directory names");
    } else {
      problems.push(
        ...raw.testDirs.filter((d) => !isValidTestDir(d)).map((d) => `testBoundaries.testDirs: invalid test directory "${String(d)}"`)
      );
    }
  }
  if (raw.exclude !== undefined && (!Array.isArray(raw.exclude) || !raw.exclude.every(isValidExclude))) {
    problems.push("testBoundaries.exclude: must be an array of non-empty glob strings");
  }
}

export function testExcludeGlobsOf(manifest, targetPkg) {
  const config = testBoundaryConfig(manifest);
  if (config === undefined) {
    return [...TEST_FILES];
  }
  const entries = targetPackagesOf(manifest, targetPkg);
  const srcRoots = targetPkg === undefined || entries.length > 0 ? entries.map(([, pkg]) => pkgSrc(pkg.folder)) : ["src"];
  return [...TEST_FILES, ...new Set(srcRoots.flatMap((src) => config.testDirs.map((dir) => `${src}/**/${dir}/**`)))];
}

export function testFilesOf(manifest, targetPkg, config) {
  const files = new Set();
  for (const [, pkg] of targetPackagesOf(manifest, targetPkg)) {
    const src = pkgSrc(pkg.folder);
    const dir = pkgDir(pkg.folder);
    files.add(`${src}/**/*.{test,spec}.${TEST_CODE_EXTS}`);
    for (const d of config.testDirs) {
      files.add(`${src}/**/${d}/**/*.${TEST_CODE_EXTS}`);
      files.add(`${joinPosix(dir, d)}/**/*.${TEST_CODE_EXTS}`);
    }
  }
  if (targetPkg === undefined && !hasRootPackage(manifest)) {
    for (const d of config.testDirs) {
      files.add(`${d}/**/*.${TEST_CODE_EXTS}`);
    }
  }
  return [...files];
}

/**
 * Element descriptors for `boundaries/elements`. Directory scopes appear in precedence order; file scopes live in
 * `boundaries/files` instead. Skip the undeclared fallback when an area already registers the exact same `src` root.
 */
export function elementsOf(scopes, manifest) {
  const seenPatterns = new Set();
  const elements = [];
  for (const scope of scopes) {
    if (scope.file === true) {
      continue;
    }
    if (scope.undeclared === true && seenPatterns.has(scope.pattern)) {
      continue;
    }
    seenPatterns.add(scope.pattern);
    elements.push({
      type: scope.type,
      pattern: scope.pattern,
      partialMatch: false,
      exclusive: true
    });
  }
  const testConfig = manifest ? testBoundaryConfig(manifest) : undefined;
  if (testConfig && testConfig.testDirs.length > 0) {
    for (const [pkgName, pkgRule] of Object.entries(manifest.packages)) {
      elements.push({
        type: testElementType(pkgName),
        pattern: testConfig.testDirs.map((dir) => joinPosix(pkgDir(pkgRule.folder), dir)),
        partialMatch: false,
        exclusive: true
      });
    }
    if (!hasRootPackage(manifest)) {
      elements.push({ type: ROOT_TEST_ELEMENT, pattern: [...testConfig.testDirs], partialMatch: false, exclusive: true });
    }
  }
  return elements;
}

export function filesOf(scopes, entryFiles) {
  const seen = new Set();
  const files = [];
  const add = (category, pattern) => {
    const key = `${category}\0${pattern}`;
    if (!seen.has(key)) {
      seen.add(key);
      files.push({ category, pattern });
    }
  };
  for (const pattern of entryFiles) {
    add("entry", pattern);
  }
  for (const scope of scopes) {
    if (scope.file === true) {
      add(scope.type, scope.pattern);
    }
  }
  return files;
}

export function scopeOf(scopes, filePath) {
  return scopes.find((scope) => matchesGlob(filePath, scope.file === true ? scope.pattern : `${scope.pattern}/**`));
}
