import {
  ROOT_TEST_ELEMENT,
  contextDirectory,
  contextFacadeFile,
  contextPublicTargets,
  hasContextFacade,
  hasRootPackage,
  isRootContext,
  joinPosix,
  normalizeExports,
  pkgDir,
  targetPackagesOf,
  testElementType
} from "../../scopes.js";
import {
  allowedWorkspacePolicies,
  complementEntities,
  externalEntity,
  modulesOfDep,
  scopeHiddenRestrictions,
  scopeWorkspaceRestrictions,
  subpathEntity,
  subpathsOfDep
} from "./workspace.js";

const nodeBuiltins = () => [{ module: { origin: "core" } }, { module: { origin: "external", source: "node:*" } }];
// Extglob matches element types with zero or more `/` segments (e.g. `integrations/feed`) without matching sibling packages.
const anyPkgElement = (pkgName) => `${pkgName}:?(**/)*`;

function entityForType(scopes, pkgName, type) {
  const scope = scopes.find((candidate) => candidate.type === type);
  if (scope?.file === true) {
    return { element: { type: anyPkgElement(pkgName) }, file: { categories: type } };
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
  return {
    ...baseEntity,
    file: { ...baseEntity.file, path: dep.from.map((glob) => joinPosix(dir, glob)) }
  };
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
      disallow: { to: nodeBuiltins() },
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
      disallow: { to: { element: { type: anyPkgElement(pkgName) }, module: { origin: "local" } } },
      message: "[layer] {{dependency.source}}: {{from.element.type}} may not import {{to.element.type}}"
    },
    {
      from: fromAny,
      disallow: {
        to: [
          { element: { type: `!${anyPkgElement(pkgName)}` }, module: { origin: "local" } },
          { element: { isUnknown: true }, module: { origin: "local" } }
        ]
      },
      message: `[relative-escape] {{dependency.source}}: leaves ${pkgName}; import another package by its name`
    },
    {
      from: fromAny,
      disallow: { to: { file: { path: null }, module: { origin: "local" } } },
      message: "[unresolved] {{dependency.source}}: the import resolver found no file"
    }
  ];
}

function allowedPoliciesForScope(manifest, scopes, pkgName, pkgRule, scope) {
  const dir = pkgDir(pkgRule.folder);
  const from = entityForType(scopes, pkgName, scope.type);
  const externals = pkgRule.external.filter(
    (specifier) => scope.external === true || (Array.isArray(scope.external) && scope.external.includes(specifier))
  );
  const policies = [];
  if (scope.nodeBuiltins) {
    policies.push({ from, allow: { to: nodeBuiltins() } });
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
        to: { element: { type: anyPkgElement(pkgName) }, module: { origin: "local" } },
        dependency: { source: [...sources] }
      }
    });
  }
  if (scope.context !== undefined) {
    const ctxRule = pkgRule.contexts[scope.context];
    for (const dep of upstreamEntriesOf(ctxRule)) {
      const targets = contextPublicTargets(manifest, pkgName, pkgRule, dep.context);
      if (targets.length === 0) {
        continue;
      }
      const typeOnly = dep.kind === "type" || scope.upstream === "type";
      policies.push({
        from,
        allow: {
          to: targets.map((target) => localEntityForType(scopes, pkgName, target)),
          ...(typeOnly ? { dependency: { kind: "type" } } : {})
        }
      });
    }
  }
  if (externals.length > 0) {
    policies.push({ from, allow: { to: externalEntity(), dependency: { source: externals } } });
  }
  policies.push(...allowedWorkspacePolicies(manifest, pkgRule, dir, scope, from, depFromEntity));
  return policies;
}

function restrictedContextPolicies(manifest, scopes, pkgName, pkgRule, scope) {
  if (scope.context === undefined || scope.layer === "absent") {
    return [];
  }
  const ctxRule = pkgRule.contexts[scope.context];
  const from = entityForType(scopes, pkgName, scope.type);
  const declaredNames = new Set(upstreamNamesOf(ctxRule));
  const policies = [];
  const undeclared = Object.entries(pkgRule.contexts)
    .filter(([other, otherRule]) => other !== scope.context && !isRootContext(otherRule) && !declaredNames.has(other))
    .flatMap(([other]) =>
      contextPublicTargets(manifest, pkgName, pkgRule, other).map((target) =>
        localEntityForType(scopes, pkgName, target)
      )
    );
  if (undeclared.length > 0) {
    policies.push({
      from,
      disallow: { to: undeclared },
      message: `[context-dependency] {{dependency.source}}: ${scope.context} may not depend on this context`
    });
  }
  for (const dep of upstreamEntriesOf(ctxRule)) {
    if (dep.kind === "type" || scope.upstream === "type") {
      const targets = contextPublicTargets(manifest, pkgName, pkgRule, dep.context);
      if (targets.length > 0) {
        policies.push({
          from,
          disallow: {
            to: targets.map((target) => localEntityForType(scopes, pkgName, target)),
            dependency: { kind: "value" }
          },
          message: `[types-only] {{dependency.source}}: ${scope.type} may only use type imports from ${dep.context}`
        });
      }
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

function deepImportPolicy(targetName, targetRule, from, includeNonRootSrc = false) {
  const normalized = normalizeExports(targetRule.exports);
  if (normalized !== undefined) {
    const keys = Object.keys(normalized);
    const label = keys.map((key) => (key === "." ? targetName : `${targetName}/${key}`)).join(", ");
    return {
      from,
      disallow: { to: complementEntities(targetName, keys) },
      message: `[deep-import] {{dependency.source}}: import a declared entry (${label})`
    };
  }
  const hasRoot = Object.values(targetRule.contexts).some(isRootContext);
  if (!hasRoot && !includeNonRootSrc) {
    return undefined;
  }
  return {
    from,
    disallow: { to: externalEntity({ source: targetName, internalPath: hasRoot ? "**" : "src/**" }) },
    message: `[deep-import] {{dependency.source}}: import ${targetName} through its package entry`
  };
}

function deepImportPolicies(manifest, pkgRule, fromAny) {
  const declaredTargets = new Set(pkgRule.dependsOn.map((dep) => dep.package));
  return Object.entries(manifest.packages)
    .filter(([targetName]) => declaredTargets.has(targetName))
    .map(([targetName, targetRule]) => deepImportPolicy(targetName, targetRule, fromAny))
    .filter((policy) => policy !== undefined);
}

/**
 * Generates `boundaries/dependencies` policies for one package. Policies evaluate in order and the last match wins:
 * forbidden defaults -> package types-only -> allowed grants -> targeted restrictions so diagnostics report the most specific tag.
 */
export function policiesOfPackage(manifest, scopes, pkgName) {
  const pkgRule = manifest.packages[pkgName];
  const packageNames = Object.keys(manifest.packages);
  const dir = pkgDir(pkgRule.folder);
  const fromAny = { element: { type: anyPkgElement(pkgName) } };
  const pkgScopes = scopes.filter(
    (scope) => scope.packageKey === pkgName && scope.layer !== "absent" && !scope.undeclared
  );
  // Multiple package entries share one `entry` scope type; emit its policy set once.
  const uniqueScopes = [...new Map(pkgScopes.map((scope) => [scope.type, scope])).values()];

  return [
    ...forbiddenPolicies(manifest.manifestPath, packageNames, pkgName, fromAny),
    // Package-level types-only runs before allows so an overlapping `dependsOn` entry with a narrower `from` value
    // grant still permits value imports there; single type-only entries keep `kind: "type"` on their allows.
    ...packageTypesOnlyPolicies(manifest, pkgName, pkgRule, dir, fromAny),
    ...uniqueScopes.flatMap((scope) => allowedPoliciesForScope(manifest, scopes, pkgName, pkgRule, scope)),
    ...uniqueScopes.flatMap((scope) => restrictedContextPolicies(manifest, scopes, pkgName, pkgRule, scope)),
    ...scopeWorkspaceRestrictions(manifest, scopes, pkgName, pkgRule, uniqueScopes, dir, entityForType, depFromEntity),
    ...deepImportPolicies(manifest, pkgRule, fromAny),
    // Hidden runs after types-only, workspace and deep-import restrictions so a hidden dep always reports [layer]
    // while an undeclared package still falls back to [package-dependency].
    ...scopeHiddenRestrictions(manifest, scopes, pkgName, pkgRule, uniqueScopes, dir, entityForType, depFromEntity),
    {
      from: fromAny,
      disallow: {
        to: {
          element: { type: anyPkgElement(pkgName) },
          file: { categories: "entry" },
          module: { origin: "local" }
        }
      },
      message: "[entry] {{dependency.source}}: package entry files are importable only from outside the package"
    }
  ];
}

const pkgTestEntities = (pkgName, extra = {}) => [
  { element: { type: anyPkgElement(pkgName) }, ...extra },
  { element: { type: testElementType(pkgName) }, ...extra }
];
const localTargetsOf = (names) => names.flatMap((name) => pkgTestEntities(name, { module: { origin: "local" } }));

/** Generates `default: "allow"` test policies enforcing cross-context facades and cross-package entries. */
export function testPoliciesOf(manifest, targetPkg) {
  const packageNames = Object.keys(manifest.packages);
  const targets = targetPackagesOf(manifest, targetPkg);
  const includeRoot = targetPkg === undefined && !hasRootPackage(manifest);
  const fromAllTests = [
    ...targets.flatMap(([pkgName]) => pkgTestEntities(pkgName)),
    ...(includeRoot ? [{ element: { type: ROOT_TEST_ELEMENT } }] : [])
  ];
  if (fromAllTests.length === 0) {
    return [];
  }
  const policies = Object.entries(manifest.packages).map(([name, rule]) =>
    deepImportPolicy(name, rule, fromAllTests, true)
  );
  for (const [pkgName, pkgRule] of targets) {
    const fromPkgTest = pkgTestEntities(pkgName);
    const others = packageNames.filter((other) => other !== pkgName);
    if (others.length > 0) {
      policies.push({
        from: fromPkgTest,
        disallow: { to: localTargetsOf(others) },
        message: `[relative-escape] {{dependency.source}}: leaves ${pkgName}; import another package by its name`
      });
    }
    for (const [ctxName, ctxRule] of Object.entries(pkgRule.contexts)) {
      if (!hasContextFacade(ctxRule)) {
        continue;
      }
      const ctxDir = contextDirectory(pkgRule, ctxName, ctxRule);
      const privateTarget = {
        element: { type: anyPkgElement(pkgName) },
        file: { path: `${ctxDir}/**`, isUnknown: true },
        module: { origin: "local" }
      };
      policies.push(
        {
          from: fromPkgTest,
          disallow: { to: privateTarget },
          message: `[test-boundary] {{dependency.source}}: tests outside ${ctxName} must import ${ctxName} through ${contextFacadeFile(ctxRule)}`
        },
        { from: { element: { type: anyPkgElement(pkgName) }, file: { path: `${ctxDir}/**` } }, allow: { to: privateTarget } }
      );
    }
  }
  if (includeRoot && packageNames.length > 0) {
    policies.push({
      from: { element: { type: ROOT_TEST_ELEMENT } },
      disallow: { to: localTargetsOf(packageNames) },
      message: "[relative-escape] {{dependency.source}}: root tests must import workspace packages by package name"
    });
  }
  return policies;
}
