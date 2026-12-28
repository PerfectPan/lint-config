import { normalizeExports, normalizeHiddenEntry, normalizeSubpath, normalizeWorkspaceGrant } from "../scopes.js";

export const externalEntity = (module = {}) => ({ module: { origin: "external", ...module } });
export const subpathEntity = (pkgName, subpath) =>
  externalEntity({ source: pkgName, internalPath: subpath === "." ? null : subpath });

export function subpathsOfDep(manifest, dep) {
  if (dep.subpaths !== undefined) {
    return dep.subpaths.map(normalizeSubpath);
  }
  const normalized = normalizeExports(manifest.packages[dep.package]?.exports);
  return normalized === undefined ? undefined : Object.keys(normalized);
}

export function modulesOfDep(manifest, dep) {
  const subpaths = subpathsOfDep(manifest, dep);
  if (subpaths === undefined) {
    return [
      externalEntity({ source: dep.package, internalPath: null }),
      externalEntity({ source: dep.package, internalPath: "**" })
    ];
  }
  return subpaths.map((subpath) => subpathEntity(dep.package, subpath));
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

export function complementEntities(pkgName, allowedKeys) {
  const nonRoot = allowedKeys.filter((key) => key !== ".");
  const entities = [];
  if (!allowedKeys.includes(".")) {
    entities.push(externalEntity({ source: pkgName, internalPath: null }));
  }
  if (nonRoot.length === 0) {
    entities.push(externalEntity({ source: pkgName, internalPath: "**" }));
  } else {
    entities.push(externalEntity({ source: pkgName, internalPath: nonExportedPatterns(nonRoot) }));
  }
  return entities;
}

function hiddenForDep(packages, hidden, depPackage) {
  let whole = false;
  const subpaths = new Set();
  for (const entry of hidden) {
    const parsed = normalizeHiddenEntry(packages, entry);
    if (parsed.package !== depPackage) {
      continue;
    }
    if (parsed.subpath === undefined) {
      whole = true;
    } else {
      subpaths.add(parsed.subpath);
    }
  }
  return { whole, subpaths };
}

function matchingGrants(workspace, depPackage) {
  return workspace
    .map(normalizeWorkspaceGrant)
    .filter((grant) => grant.package === depPackage || grant.package === "*");
}

function allowDepEntry(from, to, typeOnly) {
  return {
    from,
    allow: {
      to,
      ...(typeOnly ? { dependency: { kind: "type" } } : {})
    }
  };
}

function allowWholeDep(dep, scopedFrom, typeOnly) {
  return allowDepEntry(
    scopedFrom,
    [
      externalEntity({ source: dep.package, internalPath: null }),
      externalEntity({ source: dep.package, internalPath: "**" })
    ],
    typeOnly
  );
}

function allowedForUnrestricted(dep, scopedFrom, subpaths, targetExports, hiddenSubpaths, forceTypes) {
  if (subpaths === undefined) {
    return [allowWholeDep(dep, scopedFrom, dep.kind === "type" || forceTypes)];
  }
  return subpaths
    .filter((subpath) => !hiddenSubpaths.has(subpath))
    .map((subpath) => {
      const exportKind = targetExports?.[subpath] ?? "value";
      return allowDepEntry(
        scopedFrom,
        subpathEntity(dep.package, subpath),
        dep.kind === "type" || exportKind === "type" || forceTypes
      );
    });
}

function allowedForGrants(dep, scopedFrom, subpaths, targetExports, hiddenSubpaths, grants) {
  if (subpaths !== undefined) {
    return subpaths.flatMap((subpath) => {
      if (hiddenSubpaths.has(subpath)) {
        return [];
      }
      const subGrants = grants.filter((g) => g.subpaths === undefined || g.subpaths.includes(subpath));
      if (subGrants.length === 0) {
        return [];
      }
      const exportKind = targetExports?.[subpath] ?? "value";
      const typeOnly = dep.kind === "type" || exportKind === "type" || !subGrants.some((g) => g.kind === "value");
      return [allowDepEntry(scopedFrom, subpathEntity(dep.package, subpath), typeOnly)];
    });
  }
  const policies = [];
  const wholeGrants = grants.filter((g) => g.subpaths === undefined);
  if (wholeGrants.length > 0) {
    policies.push(allowWholeDep(dep, scopedFrom, dep.kind === "type" || !wholeGrants.some((g) => g.kind === "value")));
  }
  for (const subpath of new Set(grants.flatMap((g) => g.subpaths ?? []))) {
    if (hiddenSubpaths.has(subpath)) {
      continue;
    }
    const subGrants = grants.filter((g) => g.subpaths === undefined || g.subpaths.includes(subpath));
    policies.push(
      allowDepEntry(
        scopedFrom,
        subpathEntity(dep.package, subpath),
        dep.kind === "type" || !subGrants.some((g) => g.kind === "value")
      )
    );
  }
  return policies;
}

export function allowedWorkspacePolicies(manifest, pkgRule, dir, scope, from, depFromEntity) {
  if (scope.workspace === "none") {
    return [];
  }
  const policies = [];
  for (const dep of pkgRule.dependsOn) {
    const hiddenInfo = hiddenForDep(manifest.packages, scope.hidden, dep.package);
    if (hiddenInfo.whole) {
      continue;
    }
    const scopedFrom = depFromEntity(from, dir, dep);
    const targetExports = normalizeExports(manifest.packages[dep.package]?.exports);
    const subpaths = subpathsOfDep(manifest, dep);
    if (scope.workspace === "any" || scope.workspace === "types") {
      policies.push(
        ...allowedForUnrestricted(
          dep,
          scopedFrom,
          subpaths,
          targetExports,
          hiddenInfo.subpaths,
          scope.workspace === "types"
        )
      );
      continue;
    }
    const grants = matchingGrants(scope.workspace, dep.package);
    if (grants.length > 0) {
      policies.push(...allowedForGrants(dep, scopedFrom, subpaths, targetExports, hiddenInfo.subpaths, grants));
    }
  }
  return policies;
}

function disallowLayer(from, to, scopeType) {
  return {
    from,
    disallow: { to },
    message: `[layer] {{dependency.source}}: ${scopeType} may not import {{to.module.source}}`
  };
}

function disallowLayerSubpath(from, to, scopeType) {
  return {
    from,
    disallow: { to },
    message: `[layer] {{dependency.source}}: ${scopeType} may not import {{dependency.source}}`
  };
}

function disallowTypesOnly(from, to, scopeType) {
  return {
    from,
    disallow: { to, dependency: { kind: "value" } },
    message: `[types-only] {{dependency.source}}: ${scopeType} may only use type imports from {{to.module.source}}`
  };
}

function restrictDepByGrants(manifest, dep, scopedFrom, scopeType, workspace) {
  const grants = matchingGrants(workspace, dep.package);
  if (grants.length === 0) {
    return [disallowLayer(scopedFrom, modulesOfDep(manifest, dep), scopeType)];
  }
  const subpaths = subpathsOfDep(manifest, dep);
  if (subpaths !== undefined) {
    return subpaths.flatMap((subpath) => {
      const subGrants = grants.filter((g) => g.subpaths === undefined || g.subpaths.includes(subpath));
      if (subGrants.length === 0) {
        return [disallowLayerSubpath(scopedFrom, subpathEntity(dep.package, subpath), scopeType)];
      }
      return subGrants.some((g) => g.kind === "value")
        ? []
        : [disallowTypesOnly(scopedFrom, subpathEntity(dep.package, subpath), scopeType)];
    });
  }
  const wholeGrants = grants.filter((g) => g.subpaths === undefined);
  const specificSubpaths = [...new Set(grants.flatMap((g) => g.subpaths ?? []))];
  if (wholeGrants.length === 0) {
    const out = [disallowLayerSubpath(scopedFrom, complementEntities(dep.package, specificSubpaths), scopeType)];
    for (const subpath of specificSubpaths) {
      const subGrants = grants.filter((g) => g.subpaths !== undefined && g.subpaths.includes(subpath));
      if (!subGrants.some((g) => g.kind === "value")) {
        out.push(disallowTypesOnly(scopedFrom, subpathEntity(dep.package, subpath), scopeType));
      }
    }
    return out;
  }
  if (wholeGrants.some((g) => g.kind === "value")) {
    return [];
  }
  const valueSubpaths = specificSubpaths.filter((subpath) =>
    grants.some((g) => g.kind === "value" && g.subpaths !== undefined && g.subpaths.includes(subpath))
  );
  const target =
    valueSubpaths.length === 0 ? modulesOfDep(manifest, dep) : complementEntities(dep.package, valueSubpaths);
  return [disallowTypesOnly(scopedFrom, target, scopeType)];
}

export function scopeWorkspaceRestrictions(
  manifest,
  scopes,
  pkgName,
  pkgRule,
  pkgScopes,
  dir,
  entityForType,
  depFromEntity
) {
  const policies = [];
  for (const scope of pkgScopes) {
    const from = entityForType(scopes, pkgName, scope.type);
    if (scope.workspace === "types") {
      for (const dep of pkgRule.dependsOn) {
        policies.push(disallowTypesOnly(depFromEntity(from, dir, dep), modulesOfDep(manifest, dep), scope.type));
      }
    } else if (scope.workspace === "none") {
      for (const dep of pkgRule.dependsOn) {
        policies.push(disallowLayer(depFromEntity(from, dir, dep), modulesOfDep(manifest, dep), scope.type));
      }
    } else if (Array.isArray(scope.workspace)) {
      for (const dep of pkgRule.dependsOn) {
        policies.push(
          ...restrictDepByGrants(manifest, dep, depFromEntity(from, dir, dep), scope.type, scope.workspace)
        );
      }
    }
  }
  return policies;
}

export function scopeHiddenRestrictions(
  manifest,
  scopes,
  pkgName,
  pkgRule,
  pkgScopes,
  dir,
  entityForType,
  depFromEntity
) {
  const policies = [];
  for (const scope of pkgScopes) {
    if (scope.hidden.length === 0) {
      continue;
    }
    const from = entityForType(scopes, pkgName, scope.type);
    for (const dep of pkgRule.dependsOn) {
      const hiddenInfo = hiddenForDep(manifest.packages, scope.hidden, dep.package);
      const scopedFrom = depFromEntity(from, dir, dep);
      if (hiddenInfo.whole) {
        policies.push({
          from: scopedFrom,
          disallow: { to: externalEntity({ source: dep.package }) },
          message: `[layer] {{dependency.source}}: ${scope.type} may not import {{to.module.source}}, not even its types`
        });
        continue;
      }
      for (const subpath of hiddenInfo.subpaths) {
        policies.push({
          from: scopedFrom,
          disallow: { to: subpathEntity(dep.package, subpath) },
          message: `[layer] {{dependency.source}}: ${scope.type} may not import {{dependency.source}}, not even its types`
        });
      }
    }
  }
  return policies;
}
