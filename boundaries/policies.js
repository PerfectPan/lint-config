import { contextType, isRootContext, joinPosix, normalizeExports, normalizeSubpath, pkgDir } from "./scopes.js";

const NODE_BUILTINS = [{ module: { origin: "core" } }, { module: { origin: "external", source: "node:*" } }];
const externalEntity = (module = {}) => ({ module: { origin: "external", ...module } });
const subpathEntity = (pkgName, subpath) =>
  externalEntity({ source: pkgName, internalPath: subpath === "." ? null : subpath });

function entityForType(scopes, pkgName, type) {
  const scope = scopes.find((candidate) => candidate.type === type);
  if (scope?.file === true) {
    return { element: { type: `${pkgName}:*` }, file: { categories: type } };
  }
  // Directory scopes exclude files registered in `boundaries/files` (entries, public.ts, file-level areas) so a
  // parent directory element (such as `areas.src` or a `.` layer) never overrides a file scope's policies.
  const hasFileScopes = scopes.some((candidate) => candidate.packageKey === pkgName && candidate.file === true);
  return hasFileScopes ? { element: { type }, file: { isUnknown: true } } : { element: { type } };
}

function localEntityForType(scopes, pkgName, type) {
  return { ...entityForType(scopes, pkgName, type), module: { origin: "local" } };
}

function depFromEntity(baseEntity, dir, dep) {
  if (dep.from === undefined) {
    return baseEntity;
  }
  return { ...baseEntity, file: { ...baseEntity.file, path: dep.from.map((glob) => joinPosix(dir, glob)) } };
}

function subpathsOfDep(manifest, dep) {
  if (dep.subpaths !== undefined) {
    return dep.subpaths.map(normalizeSubpath);
  }
  const normalized = normalizeExports(manifest.packages[dep.package]?.exports);
  return normalized === undefined ? undefined : Object.keys(normalized);
}

function modulesOfDep(manifest, dep) {
  const subpaths = subpathsOfDep(manifest, dep);
  if (subpaths === undefined) {
    return [
      externalEntity({ source: dep.package, internalPath: null }),
      externalEntity({ source: dep.package, internalPath: "**" })
    ];
  }
  return subpaths.map((subpath) => subpathEntity(dep.package, subpath));
}

function upstreamNamesOf(ctxRule) {
  return ctxRule.dependsOn.map((entry) => (typeof entry === "string" ? entry : entry.context));
}

function upstreamEntriesOf(ctxRule) {
  return ctxRule.dependsOn.map((entry) =>
    typeof entry === "string" ? { context: entry, kind: "value" } : { context: entry.context, kind: entry.kind }
  );
}

function forbiddenPolicies(manifestPath, packageNames, pkgName, fromAny) {
  return [
    {
      from: fromAny,
      disallow: { to: NODE_BUILTINS },
      message: "[node-builtin] Node built-ins belong behind the declared IO boundaries"
    },
    {
      from: fromAny,
      disallow: { to: externalEntity() },
      message: `[external-dependency] {{dependency.source}}: not in the external allowlist of ${pkgName} (${manifestPath})`
    },
    {
      from: fromAny,
      disallow: { to: externalEntity({ source: packageNames }) },
      message: `[package-dependency] {{dependency.source}}: ${pkgName} may not depend on {{to.module.source}} (${manifestPath})`
    },
    {
      from: fromAny,
      disallow: { to: { element: { type: `${pkgName}:*` }, module: { origin: "local" } } },
      message: "[layer] {{dependency.source}}: {{from.element.type}} may not import {{to.element.type}}"
    },
    {
      from: fromAny,
      disallow: {
        to: [
          { element: { type: `!${pkgName}:*` }, module: { origin: "local" } },
          { element: { isUnknown: true }, module: { origin: "local" } }
        ]
      },
      message: `[relative-escape] {{dependency.source}}: leaves ${pkgName}; import another package by its name`
    },
    {
      from: fromAny,
      disallow: { to: { element: { isUnknown: true, path: null }, module: { origin: "local" } } },
      message: "[unresolved] {{dependency.source}}: the import resolver found no file"
    }
  ];
}

function allowedWorkspacePolicies(manifest, pkgRule, dir, scope, from) {
  if (scope.workspace === "none") {
    return [];
  }
  const policies = [];
  for (const dep of pkgRule.dependsOn) {
    if (scope.hidden.includes(dep.package)) {
      continue;
    }
    if (Array.isArray(scope.workspace) && !scope.workspace.includes(dep.package)) {
      continue;
    }
    const scopedFrom = depFromEntity(from, dir, dep);
    const targetExports = normalizeExports(manifest.packages[dep.package]?.exports);
    const subpaths = subpathsOfDep(manifest, dep);
    if (subpaths === undefined) {
      const typeOnly = dep.kind === "type" || scope.workspace === "types";
      policies.push({
        from: scopedFrom,
        allow: {
          to: [
            externalEntity({ source: dep.package, internalPath: null }),
            externalEntity({ source: dep.package, internalPath: "**" })
          ],
          ...(typeOnly ? { dependency: { kind: "type" } } : {})
        }
      });
      continue;
    }
    for (const subpath of subpaths) {
      const exportKind = targetExports?.[subpath] ?? "value";
      const typeOnly = dep.kind === "type" || exportKind === "type" || scope.workspace === "types";
      policies.push({
        from: scopedFrom,
        allow: {
          to: subpathEntity(dep.package, subpath),
          ...(typeOnly ? { dependency: { kind: "type" } } : {})
        }
      });
    }
  }
  return policies;
}

function allowedPoliciesForScope(manifest, scopes, pkgName, pkgRule, scope) {
  const dir = pkgDir(pkgRule.folder);
  const from = entityForType(scopes, pkgName, scope.type);
  const externals = pkgRule.external.filter(
    (specifier) => scope.external === true || (Array.isArray(scope.external) && scope.external.includes(specifier))
  );
  const policies = [];
  if (scope.nodeBuiltins) {
    policies.push({ from, allow: { to: NODE_BUILTINS } });
  }
  if (scope.imports.length > 0) {
    policies.push({
      from,
      allow: { to: scope.imports.map((target) => localEntityForType(scopes, pkgName, target)) }
    });
  }
  for (const [file, sources] of Object.entries(scope.localImports ?? {})) {
    if (sources.length === 0) {
      continue;
    }
    policies.push({
      from: { ...from, file: { ...from.file, path: joinPosix(dir, file) } },
      allow: {
        to: { element: { type: `${pkgName}:*` }, module: { origin: "local" } },
        dependency: { source: [...sources] }
      }
    });
  }
  if (scope.context !== undefined) {
    const ctxRule = pkgRule.contexts[scope.context];
    for (const dep of upstreamEntriesOf(ctxRule)) {
      const typeOnly = dep.kind === "type" || scope.upstream === "type";
      policies.push({
        from,
        allow: {
          to: localEntityForType(scopes, pkgName, contextType(pkgName, dep.context, "public")),
          ...(typeOnly ? { dependency: { kind: "type" } } : {})
        }
      });
    }
  }
  if (externals.length > 0) {
    policies.push({ from, allow: { to: externalEntity(), dependency: { source: externals } } });
  }
  policies.push(...allowedWorkspacePolicies(manifest, pkgRule, dir, scope, from));
  return policies;
}

function restrictedContextPolicies(scopes, pkgName, pkgRule, scope) {
  if (scope.context === undefined || scope.layer === "absent") {
    return [];
  }
  const ctxRule = pkgRule.contexts[scope.context];
  const from = entityForType(scopes, pkgName, scope.type);
  const declaredNames = new Set(upstreamNamesOf(ctxRule));
  const policies = [];
  const undeclared = Object.entries(pkgRule.contexts)
    .filter(([other, otherRule]) => other !== scope.context && !isRootContext(otherRule) && !declaredNames.has(other))
    .map(([other]) => localEntityForType(scopes, pkgName, contextType(pkgName, other, "public")));
  if (undeclared.length > 0) {
    policies.push({
      from,
      disallow: { to: undeclared },
      message: `[context-dependency] {{dependency.source}}: ${scope.context} may not depend on this context`
    });
  }
  for (const dep of upstreamEntriesOf(ctxRule)) {
    if (dep.kind === "type" || scope.upstream === "type") {
      policies.push({
        from,
        disallow: {
          to: localEntityForType(scopes, pkgName, contextType(pkgName, dep.context, "public")),
          dependency: { kind: "value" }
        },
        message: `[types-only] {{dependency.source}}: ${scope.type} may only use type imports from ${dep.context}`
      });
    }
  }
  return policies;
}

function packageTypesOnlyPolicies(manifest, pkgName, pkgRule, dir, fromAny) {
  const policies = [];
  for (const dep of pkgRule.dependsOn) {
    const scopedFrom = depFromEntity(fromAny, dir, dep);
    if (dep.kind === "type") {
      policies.push({
        from: scopedFrom,
        disallow: { to: modulesOfDep(manifest, dep), dependency: { kind: "value" } },
        message: `[types-only] {{dependency.source}}: ${pkgName} may only use type imports from ${dep.package} (${manifest.manifestPath})`
      });
      continue;
    }
    const targetExports = normalizeExports(manifest.packages[dep.package]?.exports);
    if (targetExports === undefined) {
      continue;
    }
    const allowedSubpaths = new Set(subpathsOfDep(manifest, dep) ?? Object.keys(targetExports));
    for (const [subpath, exportKind] of Object.entries(targetExports)) {
      if (exportKind === "type" && allowedSubpaths.has(subpath)) {
        policies.push({
          from: scopedFrom,
          disallow: { to: subpathEntity(dep.package, subpath), dependency: { kind: "value" } },
          message: `[types-only] {{dependency.source}}: ${dep.package}${subpath === "." ? "" : `/${subpath}`} exports types only`
        });
      }
    }
  }
  return policies;
}

function scopeWorkspaceRestrictions(manifest, scopes, pkgName, pkgRule, pkgScopes, dir) {
  const policies = [];
  for (const scope of pkgScopes) {
    const from = entityForType(scopes, pkgName, scope.type);
    if (scope.workspace === "types") {
      for (const dep of pkgRule.dependsOn) {
        policies.push({
          from: depFromEntity(from, dir, dep),
          disallow: { to: modulesOfDep(manifest, dep), dependency: { kind: "value" } },
          message: `[types-only] {{dependency.source}}: ${scope.type} may only use type imports from {{to.module.source}}`
        });
      }
    } else if (scope.workspace === "none" || Array.isArray(scope.workspace)) {
      for (const dep of pkgRule.dependsOn) {
        if (Array.isArray(scope.workspace) && scope.workspace.includes(dep.package)) {
          continue;
        }
        policies.push({
          from: depFromEntity(from, dir, dep),
          disallow: { to: modulesOfDep(manifest, dep) },
          message: `[layer] {{dependency.source}}: ${scope.type} may not import {{to.module.source}}`
        });
      }
    }
  }
  return policies;
}

function scopeHiddenRestrictions(scopes, pkgName, pkgRule, pkgScopes, dir) {
  const policies = [];
  for (const scope of pkgScopes) {
    if (scope.hidden.length === 0) {
      continue;
    }
    const from = entityForType(scopes, pkgName, scope.type);
    for (const dep of pkgRule.dependsOn) {
      if (!scope.hidden.includes(dep.package)) {
        continue;
      }
      policies.push({
        from: depFromEntity(from, dir, dep),
        disallow: { to: externalEntity({ source: dep.package }) },
        message: `[layer] {{dependency.source}}: ${scope.type} may not import {{to.module.source}}, not even its types`
      });
    }
  }
  return policies;
}

/**
 * Builds picomatch patterns matching every internalPath outside `keys` (including nested paths such as
 * `internal/core.js` and `util/deep.js`, and prefix-only segments when only `a/b` is exported).
 */
function nonExportedPatterns(keys) {
  const root = { exact: false, children: new Map() };
  for (const key of keys) {
    let node = root;
    for (const seg of key.split("/")) {
      let next = node.children.get(seg);
      if (next === undefined) {
        next = { exact: false, children: new Map() };
        node.children.set(seg, next);
      }
      node = next;
    }
    node.exact = true;
  }
  const out = [];
  const walk = (node, prefix) => {
    const names = [...node.children.keys()];
    if (prefix !== "" && !node.exact) {
      out.push(prefix.slice(0, -1));
    }
    if (names.length === 0) {
      out.push(`${prefix}*`, `${prefix}*/**`);
      return;
    }
    const negated = `!(${names.join("|")})`;
    out.push(`${prefix}${negated}`, `${prefix}${negated}/**`);
    for (const [name, child] of node.children) {
      walk(child, `${prefix}${name}/`);
    }
  };
  walk(root, "");
  return out;
}

function deepImportPolicies(manifest, pkgRule, fromAny) {
  const declaredTargets = new Set(pkgRule.dependsOn.map((dep) => dep.package));
  const policies = [];
  for (const [targetName, targetRule] of Object.entries(manifest.packages)) {
    if (!declaredTargets.has(targetName)) {
      continue;
    }
    const normalized = normalizeExports(targetRule.exports);
    if (normalized === undefined) {
      if (Object.values(targetRule.contexts).some(isRootContext)) {
        policies.push({
          from: fromAny,
          disallow: { to: externalEntity({ source: targetName, internalPath: "**" }) },
          message: `[deep-import] {{dependency.source}}: import ${targetName} through its package entry`
        });
      }
      continue;
    }
    const keys = Object.keys(normalized);
    const nonRoot = keys.filter((key) => key !== ".");
    const label = keys.map((key) => (key === "." ? targetName : `${targetName}/${key}`)).join(", ");
    if (!keys.includes(".")) {
      policies.push({
        from: fromAny,
        disallow: { to: externalEntity({ source: targetName, internalPath: null }) },
        message: `[deep-import] {{dependency.source}}: import a declared entry (${label})`
      });
    }
    if (nonRoot.length === 0) {
      policies.push({
        from: fromAny,
        disallow: { to: externalEntity({ source: targetName, internalPath: "**" }) },
        message: `[deep-import] {{dependency.source}}: import a declared entry (${label})`
      });
    } else {
      policies.push({
        from: fromAny,
        disallow: { to: externalEntity({ source: targetName, internalPath: nonExportedPatterns(nonRoot) }) },
        message: `[deep-import] {{dependency.source}}: import a declared entry (${label})`
      });
    }
  }
  return policies;
}

/**
 * Generates `boundaries/dependencies` policies for one package. Policies evaluate in order and the last match wins:
 * forbidden defaults -> allowed grants -> targeted restrictions so diagnostics report the most specific tag.
 */
export function policiesOfPackage(manifest, scopes, pkgName) {
  const pkgRule = manifest.packages[pkgName];
  const packageNames = Object.keys(manifest.packages);
  const dir = pkgDir(pkgRule.folder);
  const fromAny = { element: { type: `${pkgName}:*` } };
  const pkgScopes = scopes.filter(
    (scope) => scope.packageKey === pkgName && scope.layer !== "absent" && !scope.undeclared
  );

  return [
    ...forbiddenPolicies(manifest.manifestPath, packageNames, pkgName, fromAny),
    ...pkgScopes.flatMap((scope) => allowedPoliciesForScope(manifest, scopes, pkgName, pkgRule, scope)),
    ...pkgScopes.flatMap((scope) => restrictedContextPolicies(scopes, pkgName, pkgRule, scope)),
    ...packageTypesOnlyPolicies(manifest, pkgName, pkgRule, dir, fromAny),
    ...scopeWorkspaceRestrictions(manifest, scopes, pkgName, pkgRule, pkgScopes, dir),
    ...deepImportPolicies(manifest, pkgRule, fromAny),
    // Hidden runs after types-only, workspace and deep-import restrictions so a hidden dep always reports [layer]
    // while an undeclared package still falls back to [package-dependency].
    ...scopeHiddenRestrictions(scopes, pkgName, pkgRule, pkgScopes, dir),
    {
      from: fromAny,
      disallow: {
        to: {
          element: { type: `${pkgName}:*` },
          file: { categories: "entry" },
          module: { origin: "local" }
        }
      },
      message: "[entry] {{dependency.source}}: package entry files are importable only from outside the package"
    }
  ];
}
