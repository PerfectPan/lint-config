import { matchesGlob } from "node:path";

/** Join non-empty POSIX path segments without a leading `./` or `/`. */
export function joinPosix(...parts) {
  return parts
    .map((part) => part.replace(/^\/+|\/+$/g, ""))
    .filter((part) => part !== "" && part !== ".")
    .join("/");
}

export function pkgDir(folder) {
  return folder === "." ? "" : folder.replace(/^\.\/+|\/+$/g, "");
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
  return /\.(?:[cm]?[jt]s|[jt]sx)$/.test(pattern);
}

export function isRootContext(rule) {
  return rule.directory === ".";
}

export function contextDirectory(pkgRule, contextName, rule) {
  const directory = rule.directory ?? contextName;
  return directory === "." ? pkgSrc(pkgRule.folder) : joinPosix(pkgSrc(pkgRule.folder), directory);
}

export const elementType = (pkgName, name) => `${pkgName}:${name}`;
export const contextType = (pkgName, contextName, layer) => `${pkgName}:${contextName}:${layer}`;

export const TEST_FILES = ["**/*.{test,spec}.*"];

export const sourceFilesOf = (manifest) =>
  Object.values(manifest.packages).map((pkg) => `${pkgSrc(pkg.folder)}/**/*.{ts,tsx}`);

export const declarationFilesOf = (manifest) =>
  Object.values(manifest.packages).map((pkg) => `${pkgSrc(pkg.folder)}/**/*.d.ts`);

export const nonTsSourceFilesOf = (manifest) =>
  Object.values(manifest.packages).map((pkg) => `${pkgSrc(pkg.folder)}/**/*.{d.ts,js,jsx,mjs,cjs,mts,cts}`);

export function entryFileOf(pkgRule, entry) {
  return joinPosix(pkgDir(pkgRule.folder), entry.file);
}

export function entryFilesOf(manifest) {
  return Object.values(manifest.packages).flatMap((pkg) => (pkg.entries ?? []).map((entry) => entryFileOf(pkg, entry)));
}

/** Order layers so nested and concrete paths match before parent paths, wildcard `*` next, and flat `.` last. */
export function sortedLayers(layers) {
  const rank = (path) => (path === "." ? 2 : path === "*" ? 1 : 0);
  return Object.entries(layers).toSorted(([, left], [, right]) => {
    const rankDiff = rank(left.path) - rank(right.path);
    if (rankDiff !== 0) {
      return rankDiff;
    }
    const segDiff = right.path.split("/").length - left.path.split("/").length;
    if (segDiff !== 0) {
      return segDiff;
    }
    const litDiff = right.path.replaceAll("*", "").length - left.path.replaceAll("*", "").length;
    if (litDiff !== 0) {
      return litDiff;
    }
    return left.path.localeCompare(right.path);
  });
}

function areaPatternOf(pkgRule, areaRule) {
  const file = isFilePattern(areaRule.path);
  const pattern = file
    ? joinPosix(pkgDir(pkgRule.folder), areaRule.path)
    : joinPosix(pkgDir(pkgRule.folder), areaRule.path.replace(/\/\*\*$/, ""));
  return { file, pattern };
}

function sortAreaEntries(pkgRule) {
  return Object.entries(pkgRule.areas ?? {}).toSorted(([, leftRule], [, rightRule]) => {
    const left = areaPatternOf(pkgRule, leftRule);
    const right = areaPatternOf(pkgRule, rightRule);
    if (left.file !== right.file) {
      return left.file ? -1 : 1;
    }
    const leftCatchAll = leftRule.path === "src" || leftRule.path === "src/**" ? 1 : 0;
    const rightCatchAll = rightRule.path === "src" || rightRule.path === "src/**" ? 1 : 0;
    if (leftCatchAll !== rightCatchAll) {
      return leftCatchAll - rightCatchAll;
    }
    const litDiff = right.pattern.replaceAll("*", "").length - left.pattern.replaceAll("*", "").length;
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

function nonRootContextPublicTypes(pkgName, pkgRule) {
  return Object.entries(pkgRule.contexts)
    .filter(([, ctxRule]) => !isRootContext(ctxRule))
    .map(([ctxName]) => contextType(pkgName, ctxName, "public"));
}

function resolveAreaImports(manifest, pkgName, pkgRule, areaRule) {
  return areaRule.imports.flatMap((target) => {
    if (!target.startsWith("context:")) {
      return [elementType(pkgName, target)];
    }
    const ctxName = target.slice("context:".length);
    const ctxRule = pkgRule.contexts[ctxName];
    if (ctxRule === undefined) {
      return [];
    }
    if (isRootContext(ctxRule)) {
      return (manifest.kinds[ctxRule.kind] ?? []).map((layer) => contextType(pkgName, ctxName, layer));
    }
    return [contextType(pkgName, ctxName, "public")];
  });
}

function buildContextScopes(manifest, pkgName, pkgRule, orderedLayers) {
  return Object.entries(pkgRule.contexts).flatMap(([ctxName, ctxRule]) => {
    const kindLayers = manifest.kinds[ctxRule.kind] ?? [];
    const activeLayers = orderedLayers.filter(([name]) => kindLayers.includes(name));
    const hasWildcardLayer = activeLayers.some(([, rule]) => rule.path === "*");
    const contextRoot = contextDirectory(pkgRule, ctxName, ctxRule);

    // Absent layer scopes come first so a forbidden layer directory inside an extension area (at any depth)
    // matches [context-kind] instead of the enclosing `*` layer.
    const absentScopes = orderedLayers
      .filter(([name, rule]) => !kindLayers.includes(name) && !rule.path.includes("*") && rule.path !== ".")
      .map(([name, rule]) => ({
        packageKey: pkgName,
        type: contextType(pkgName, ctxName, name),
        pattern: hasWildcardLayer ? `${contextRoot}/**/${rule.path}` : `${contextRoot}/${rule.path}`,
        file: false,
        context: ctxName,
        contextKind: ctxRule.kind,
        layer: "absent",
        layerName: name,
        imports: [],
        external: false,
        workspace: "none",
        hidden: [],
        nodeBuiltins: false
      }));

    const publicScope = isRootContext(ctxRule)
      ? []
      : [
          {
            packageKey: pkgName,
            type: contextType(pkgName, ctxName, "public"),
            pattern: `${contextRoot}/public.ts`,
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
        ];

    const layerScopes = activeLayers.map(([name, rule]) => ({
      packageKey: pkgName,
      type: contextType(pkgName, ctxName, name),
      pattern: rule.path === "." ? contextRoot : `${contextRoot}/${rule.path}`,
      file: false,
      context: ctxName,
      contextKind: ctxRule.kind,
      layer: name,
      imports: rule.imports
        .filter((target) => kindLayers.includes(target))
        .map((target) => contextType(pkgName, ctxName, target)),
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
  const publicTypes = nonRootContextPublicTypes(pkgName, pkgRule);
  const entryAreaRule = pkgRule.areas?.entry;
  const hasContexts = Object.keys(pkgRule.contexts).length > 0;
  const hasSrcArea = pkgRule.areas?.src !== undefined;

  const areaEntries = sortAreaEntries(pkgRule);
  const coveredEntryFiles = new Set();
  const areaScopes = areaEntries.flatMap(([areaName, areaRule]) => {
    const { file, pattern } = areaPatternOf(pkgRule, areaRule);
    if (areaName === "entry" && entryMap.size > 0 && !entryMap.has(pattern)) {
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

/**
 * Element descriptors for `boundaries/elements`. Directory scopes appear in precedence order; file scopes live in
 * `boundaries/files` instead. Skip the undeclared fallback when an area already registers the exact same `src` root.
 */
export function elementsOf(scopes) {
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
