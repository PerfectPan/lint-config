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

export function hasContextFacade(rule) {
  return !isRootContext(rule) && rule.entry !== false;
}

export function contextFacadeFile(rule) {
  return typeof rule.entry === "string" ? rule.entry : "public.ts";
}

export function contextDirectory(pkgRule, contextName, rule) {
  const directory = rule.directory ?? contextName;
  return directory === "." ? pkgSrc(pkgRule.folder) : joinPosix(pkgSrc(pkgRule.folder), directory);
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
  return joinPosix(pkgDir(pkgRule.folder), entry.file);
}

export function entryFilesOf(manifest) {
  return Object.values(manifest.packages).flatMap((pkg) => (pkg.entries ?? []).map((entry) => entryFileOf(pkg, entry)));
}

const literalLength = (pattern) => pattern.replace(/\{[^{}]*\}/g, "").replaceAll("*", "").length;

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
    const litDiff = literalLength(right.path) - literalLength(left.path);
    if (litDiff !== 0) {
      return litDiff;
    }
    return left.path.localeCompare(right.path);
  });
}

function areaPatternOf(pkgRule, areaRule) {
  if (areaRule.path === undefined) {
    return { file: true, pattern: "" };
  }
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

function buildContextScopes(manifest, pkgName, pkgRule, orderedLayers) {
  return Object.entries(pkgRule.contexts).flatMap(([ctxName, ctxRule]) => {
    const kindLayers = manifest.kinds[ctxRule.kind] ?? [];
    const activeLayers = orderedLayers.filter(([name]) => kindLayers.includes(name));
    const hasWildcardLayer = activeLayers.some(([, rule]) => rule.path === "*");
    const contextRoot = contextDirectory(pkgRule, ctxName, ctxRule);

    // Absent layer scopes come first so a forbidden layer directory inside an extension area (at any depth)
    // matches [context-kind] instead of the enclosing `*` layer.
    const absentScopes = orderedLayers
      .filter(
        ([name, rule]) =>
          !kindLayers.includes(name) && rule.kindGated !== false && !rule.path.includes("*") && rule.path !== "."
      )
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

    const publicScope = hasContextFacade(ctxRule)
      ? [
          {
            packageKey: pkgName,
            type: contextType(pkgName, ctxName, "public"),
            pattern: `${contextRoot}/${contextFacadeFile(ctxRule)}`,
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
      pattern: rule.path === "." ? contextRoot : `${contextRoot}/${rule.path}`,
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
