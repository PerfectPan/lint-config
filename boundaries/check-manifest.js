import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  buildScopes,
  contextDirectory,
  contextFacadeFile,
  entryFileOf,
  isRootContext,
  joinPosix,
  normalizeExports,
  normalizeHiddenEntry,
  normalizeSubpath,
  normalizeWorkspaceGrant,
  pkgDir,
  pkgSrc,
  scopeOf
} from "./scopes.js";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function packageBaseName(specifier) {
  if (specifier.startsWith("@")) {
    return specifier.split("/").slice(0, 2).join("/");
  }
  return specifier.split("/")[0] ?? specifier;
}

function parsePnpmWorkspaceGlobs(text) {
  const globs = [];
  let inPackages = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "").trimEnd();
    if (line.trim() === "" || line.trim().startsWith("#")) {
      continue;
    }
    if (!inPackages) {
      if (/^packages\s*:\s*$/.test(line)) {
        inPackages = true;
      }
      continue;
    }
    if (!/^\s*-\s+/.test(line)) {
      break;
    }
    const item = line
      .replace(/^\s*-\s+/, "")
      .trim()
      .replace(/^(['"])(.*)\1$/, "$2");
    if (item !== "") {
      globs.push(item);
    }
  }
  return globs;
}

function expandWorkspaceGlobs(root, patterns) {
  const positives = patterns.filter((pattern) => !pattern.startsWith("!"));
  const negatives = patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1));
  const dirs = new Set();
  for (const pattern of positives) {
    for (const match of globSync(pattern, { cwd: root, exclude: [...negatives, "**/node_modules/**"] })) {
      const normalized = match.replaceAll("\\", "/").replace(/\/+$/, "");
      if (existsSync(join(root, normalized, "package.json"))) {
        dirs.add(normalized);
      }
    }
  }
  return [...dirs]
    .toSorted((left, right) => left.localeCompare(right))
    .map((folder) => {
      const manifest = readJson(join(root, folder, "package.json"));
      return { name: manifest.name, folder };
    });
}

function discoverWorkspacePackages(root) {
  const pnpmWorkspace = join(root, "pnpm-workspace.yaml");
  if (existsSync(pnpmWorkspace)) {
    const globs = parsePnpmWorkspaceGlobs(readFileSync(pnpmWorkspace, "utf8"));
    return expandWorkspaceGlobs(root, globs);
  }
  const rootPkgPath = join(root, "package.json");
  if (!existsSync(rootPkgPath)) {
    return [];
  }
  const rootPkg = readJson(rootPkgPath);
  const workspaces = Array.isArray(rootPkg.workspaces)
    ? rootPkg.workspaces
    : Array.isArray(rootPkg.workspaces?.packages)
      ? rootPkg.workspaces.packages
      : undefined;
  if (workspaces !== undefined) {
    return expandWorkspaceGlobs(root, workspaces);
  }
  return rootPkg.name === undefined ? [] : [{ name: rootPkg.name, folder: "." }];
}

function findCycles(nodes, edgesOf) {
  const visited = new Set();
  const cycles = [];
  const visit = (node, trail) => {
    const start = trail.indexOf(node);
    if (start >= 0) {
      cycles.push([...trail.slice(start), node].join(" -> "));
      return;
    }
    if (visited.has(node)) {
      return;
    }
    visited.add(node);
    for (const next of new Set(edgesOf(node))) {
      visit(next, [...trail, node]);
    }
  };
  for (const node of nodes) {
    visit(node, []);
  }
  return cycles;
}

function walkSourceFiles(absDir, relDir, out) {
  if (!existsSync(absDir)) {
    return;
  }
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const nextAbs = join(absDir, entry.name);
    const nextRel = joinPosix(relDir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(nextAbs, nextRel, out);
    } else if (
      entry.isFile() &&
      /\.(?:ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts") &&
      !/\.(?:test|spec)\.[^.]+$/.test(entry.name)
    ) {
      out.push(nextRel);
    }
  }
}

function checkPackageDeps(pkgName, pkgRule, pkgJson, manifestPackages, problems) {
  const isWorkspaceDep = (name, version) =>
    Object.hasOwn(manifestPackages, name) || (typeof version === "string" && version.startsWith("workspace:"));
  const runtimeRaw = {
    ...pkgJson.dependencies,
    ...pkgJson.peerDependencies,
    ...pkgJson.optionalDependencies
  };
  const allRaw = { ...runtimeRaw, ...pkgJson.devDependencies };
  const declaredWorkspace = new Set(pkgRule.dependsOn.map((dep) => dep.package));
  const runtimeWorkspace = new Set(
    Object.entries(runtimeRaw)
      .filter(([name, version]) => isWorkspaceDep(name, version))
      .map(([name]) => name)
  );
  const allWorkspace = new Set(
    Object.entries(allRaw)
      .filter(([name, version]) => isWorkspaceDep(name, version))
      .map(([name]) => name)
  );
  // Runtime workspace deps must appear in dependsOn; test-only devDependencies stay out of dependsOn while
  // type-only or bundled devDependencies declared in dependsOn are accepted via allWorkspace.
  for (const dep of runtimeWorkspace) {
    if (!declaredWorkspace.has(dep)) {
      problems.push(`${pkgName}: package.json declares workspace dependency ${dep} missing from dependsOn`);
    }
  }
  for (const dep of declaredWorkspace) {
    if (!allWorkspace.has(dep)) {
      problems.push(`${pkgName}: dependsOn declares ${dep} missing from package.json workspace dependencies`);
    }
  }

  const runtimeExternal = new Set(Object.keys(runtimeRaw).filter((name) => !allWorkspace.has(name)));
  const declaredExternalBases = new Set(pkgRule.external.map(packageBaseName));
  for (const dep of Object.keys(pkgJson.dependencies ?? {})) {
    if (!allWorkspace.has(dep) && !declaredExternalBases.has(dep)) {
      problems.push(`${pkgName}: package.json dependency ${dep} is not covered by external`);
    }
  }
  for (const base of declaredExternalBases) {
    if (!runtimeExternal.has(base)) {
      problems.push(
        `${pkgName}: external references ${base} which is not in dependencies/peerDependencies/optionalDependencies`
      );
    }
  }
}

function checkContextEntry(pkgName, pkgRule, ctxName, ctxRule, contextCount, manifest, problems) {
  if (isRootContext(ctxRule)) {
    if (contextCount > 1) {
      problems.push(`${pkgName}/${ctxName}: root context (directory ".") must be the only context in the package`);
    }
    const nonEntryAreas = Object.keys(pkgRule.areas ?? {}).filter((area) => area !== "entry");
    if (nonEntryAreas.length > 0) {
      problems.push(
        `${pkgName}/${ctxName}: root context cannot share the package with areas (${nonEntryAreas.join(", ")})`
      );
    }
    return;
  }
  if (typeof ctxRule.entry === "string" && (ctxRule.entry.startsWith("/") || ctxRule.entry.split("/").includes(".."))) {
    problems.push(`${pkgName}/${ctxName}: invalid context entry "${ctxRule.entry}"`);
    return;
  }
  if (ctxRule.entry !== false) {
    const facadeFile = contextFacadeFile(ctxRule);
    const pubFile = join(manifest.root, contextDirectory(pkgRule, ctxName, ctxRule), facadeFile);
    if (!existsSync(pubFile)) {
      problems.push(
        `${pkgName}/${ctxName}: missing ${facadeFile} (${contextDirectory(pkgRule, ctxName, ctxRule)}/${facadeFile})`
      );
    }
  }
}

function checkOneContext(pkgName, pkgRule, ctxName, ctxRule, contextCount, manifest, dirs, problems) {
  if (!Object.hasOwn(manifest.kinds, ctxRule.kind)) {
    problems.push(`${pkgName}/${ctxName}: unknown context kind "${ctxRule.kind}"`);
  }
  const rawDir = ctxRule.directory ?? ctxName;
  if (rawDir !== "." && (rawDir.startsWith("/") || rawDir.split("/").includes(".."))) {
    problems.push(`${pkgName}/${ctxName}: invalid context directory "${rawDir}"`);
  }
  checkContextEntry(pkgName, pkgRule, ctxName, ctxRule, contextCount, manifest, problems);
  const resolvedDir = contextDirectory(pkgRule, ctxName, ctxRule);
  for (const [otherName, otherDir] of dirs) {
    if (otherDir === resolvedDir || otherDir.startsWith(`${resolvedDir}/`) || resolvedDir.startsWith(`${otherDir}/`)) {
      problems.push(
        `${pkgName}/${ctxName}: context directory "${resolvedDir}" overlaps with "${otherName}" ("${otherDir}")`
      );
    }
  }
  dirs.set(ctxName, resolvedDir);

  for (const dep of ctxRule.dependsOn) {
    const target = typeof dep === "string" ? dep : dep.context;
    if (!Object.hasOwn(pkgRule.contexts, target)) {
      problems.push(`${pkgName}/${ctxName}: dependsOn references unknown context "${target}"`);
    }
  }
}

function checkContexts(pkgName, pkgRule, manifest, problems) {
  const entries = Object.entries(pkgRule.contexts);
  const dirs = new Map();
  for (const [ctxName, ctxRule] of entries) {
    checkOneContext(pkgName, pkgRule, ctxName, ctxRule, entries.length, manifest, dirs, problems);
  }
  for (const cycle of findCycles(Object.keys(pkgRule.contexts), (ctx) =>
    pkgRule.contexts[ctx].dependsOn
      .map((dep) => (typeof dep === "string" ? dep : dep.context))
      .filter((target) => Object.hasOwn(pkgRule.contexts, target))
  )) {
    problems.push(`${pkgName}: context dependency cycle ${cycle}`);
  }
}

function checkWorkspaceAccess(owner, workspace, manifest, problems) {
  if (!Array.isArray(workspace)) {
    return;
  }
  for (const raw of workspace) {
    const grant = normalizeWorkspaceGrant(raw);
    if (grant.package === "*") {
      continue;
    }
    const target = manifest.packages[grant.package];
    if (target === undefined) {
      problems.push(`${owner}: workspace references unknown package "${grant.package}"`);
      continue;
    }
    const targetExports = normalizeExports(target.exports);
    if (grant.subpaths === undefined || targetExports === undefined) {
      continue;
    }
    for (const subpath of grant.subpaths) {
      if (!Object.hasOwn(targetExports, subpath)) {
        problems.push(`${owner}: workspace subpath "${subpath}" is not exported by ${grant.package}`);
      }
    }
  }
}

function checkGlobalRefs(manifest, problems) {
  const allAreas = new Set(Object.values(manifest.packages).flatMap((pkg) => Object.keys(pkg.areas ?? {})));
  for (const [kind, layerNames] of Object.entries(manifest.kinds)) {
    for (const layerName of layerNames) {
      if (!Object.hasOwn(manifest.layers, layerName)) {
        problems.push(`kind "${kind}": references unknown layer "${layerName}"`);
      }
    }
  }
  for (const [layerName, layerRule] of Object.entries(manifest.layers)) {
    for (const target of layerRule.imports) {
      if (target.startsWith("area:")) {
        const areaName = target.slice("area:".length);
        if (!allAreas.has(areaName)) {
          problems.push(`layer "${layerName}": imports unknown area "${areaName}"`);
        }
      }
    }
    checkWorkspaceAccess(`layer "${layerName}"`, layerRule.workspace, manifest, problems);
    for (const hiddenSpec of layerRule.hidden ?? []) {
      const parsed = normalizeHiddenEntry(manifest.packages, hiddenSpec);
      if (!Object.hasOwn(manifest.packages, parsed.package)) {
        problems.push(`layer "${layerName}": hidden references unknown package "${hiddenSpec}"`);
      }
    }
  }
}

function checkDependsOn(pkgName, pkgRule, manifest, problems) {
  for (const dep of pkgRule.dependsOn) {
    const target = manifest.packages[dep.package];
    if (target === undefined) {
      problems.push(`${pkgName}: dependsOn references unknown package "${dep.package}"`);
      continue;
    }
    const targetExports = normalizeExports(target.exports);
    if (dep.subpaths === undefined || targetExports === undefined) {
      continue;
    }
    for (const subpath of dep.subpaths) {
      if (!Object.hasOwn(targetExports, normalizeSubpath(subpath))) {
        problems.push(`${pkgName}: dependsOn subpath "${subpath}" is not exported by ${dep.package}`);
      }
    }
  }
}

function checkAreas(pkgName, pkgRule, manifest, problems) {
  for (const [areaName, areaRule] of Object.entries(pkgRule.areas ?? {})) {
    checkWorkspaceAccess(`${pkgName}:${areaName}`, areaRule.workspace, manifest, problems);
    for (const target of areaRule.imports) {
      if (target.startsWith("context:")) {
        const ctxName = target.slice("context:".length);
        if (!Object.hasOwn(pkgRule.contexts, ctxName)) {
          problems.push(`${pkgName}:${areaName}: imports unknown context "${ctxName}"`);
        }
      } else if (!Object.hasOwn(pkgRule.areas ?? {}, target)) {
        problems.push(`${pkgName}:${areaName}: imports unknown area "${target}"`);
      }
    }
  }
}

function checkSourceCoverage(pkgName, pkgRule, manifest, scopes, problems) {
  const srcRel = pkgSrc(pkgRule.folder);
  const sourceFiles = [];
  walkSourceFiles(join(manifest.root, srcRel), srcRel, sourceFiles);
  for (const file of sourceFiles) {
    const scope = scopeOf(scopes, file);
    if (scope === undefined || scope.undeclared === true) {
      problems.push(`${pkgName}: uncovered source file ${file}`);
    } else if (scope.layer === "absent") {
      problems.push(
        `${pkgName}: source file ${file} is in layer "${scope.layerName}/" disallowed by kind "${scope.contextKind}"`
      );
    }
  }
}

function checkPackage(pkgName, pkgRule, manifest, scopes, problems) {
  const dir = pkgDir(pkgRule.folder);
  const pkgJsonPath = join(manifest.root, dir, "package.json");
  if (!existsSync(pkgJsonPath)) {
    problems.push(`${pkgName}: missing package.json at ${joinPosix(dir, "package.json")}`);
  } else {
    const pkgJson = readJson(pkgJsonPath);
    if (pkgJson.name !== pkgName) {
      problems.push(`${pkgName}: package.json name is "${pkgJson.name}" instead of "${pkgName}"`);
    }
    checkPackageDeps(pkgName, pkgRule, pkgJson, manifest.packages, problems);
  }

  checkDependsOn(pkgName, pkgRule, manifest, problems);
  checkAreas(pkgName, pkgRule, manifest, problems);

  for (const entry of pkgRule.entries ?? []) {
    const relEntry = entryFileOf(pkgRule, entry);
    if (!existsSync(join(manifest.root, relEntry))) {
      problems.push(`${pkgName}: declared entry file does not exist: ${relEntry}`);
    }
  }

  checkContexts(pkgName, pkgRule, manifest, problems);
  checkSourceCoverage(pkgName, pkgRule, manifest, scopes, problems);
}

/**
 * Validates a boundary manifest against the repository on disk: workspace packages vs `packages`, `package.json`
 * dependencies vs `dependsOn`/`external`, acyclic package and context graphs, declared entries and `public.ts`
 * existence, and full coverage of source files under each package's `src/`.
 */
export function checkManifest(manifest) {
  const problems = [];
  checkGlobalRefs(manifest, problems);

  for (const { name, folder } of discoverWorkspacePackages(manifest.root)) {
    if (!Object.hasOwn(manifest.packages, name)) {
      problems.push(`undeclared workspace package ${name} (${folder})`);
    }
  }

  const scopes = buildScopes(manifest);
  for (const [pkgName, pkgRule] of Object.entries(manifest.packages)) {
    checkPackage(pkgName, pkgRule, manifest, scopes, problems);
  }

  for (const cycle of findCycles(Object.keys(manifest.packages), (pkgName) =>
    manifest.packages[pkgName].dependsOn
      .map((dep) => dep.package)
      .filter((target) => Object.hasOwn(manifest.packages, target))
  )) {
    problems.push(`package dependency cycle ${cycle}`);
  }

  return { problems };
}
