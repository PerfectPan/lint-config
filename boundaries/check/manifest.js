import { existsSync, readdirSync } from "node:fs";
import { join, matchesGlob, posix } from "node:path";

import { checkPackageDeps } from "./dependencies.js";
import { buildPackageLayoutSpec, checkFileLayout, resolveLayoutOwner, validateManifestLayouts } from "../layout.js";
import {
  absentLayersForKind,
  buildScopes,
  contextDirectory,
  contextFacadeFile,
  entryFileOf,
  expandBraces,
  isFilePattern,
  isRootContext,
  joinPosix,
  normalizeExports,
  normalizeHiddenEntry,
  normalizeRelPath,
  normalizeSubpath,
  normalizeWorkspaceGrant,
  pkgDir,
  pkgSrc,
  scopeOf,
  sortedLayers,
  testBoundaryConfig,
  validateTestBoundaries
} from "../scopes.js";
import { discoverWorkspacePackages, readJson } from "./workspaces.js";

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

function walkSourceFiles(absDir, relDir, out, testOut, testDirGlobs) {
  if (!existsSync(absDir)) {
    return;
  }
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const nextAbs = join(absDir, entry.name);
    const nextRel = joinPosix(relDir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(nextAbs, nextRel, out, testOut, testDirGlobs);
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      if (testDirGlobs.some((glob) => posix.matchesGlob(nextRel, glob))) {
        continue;
      }
      if (/\.(?:test|spec)\.[^.]+$/.test(entry.name)) {
        if (testOut !== undefined) {
          testOut.push(nextRel);
        }
      } else {
        out.push(nextRel);
      }
    }
  }
}

function pathsOverlap(left, right) {
  const leftSegs = left.split("/");
  const rightSegs = right.split("/");
  const limit = Math.min(leftSegs.length, rightSegs.length);
  for (let i = 0; i < limit; i += 1) {
    const l = leftSegs[i];
    const r = rightSegs[i];
    if (l === "**" || r === "**") {
      return true;
    }
    if (l !== r && !matchesGlob(l, r) && !matchesGlob(r, l)) {
      return false;
    }
  }
  return true;
}

function checkRootContextAreas(pkgName, pkgRule, ctxName, ctxRule, manifest, problems) {
  const kindLayers = manifest.kinds[ctxRule.kind] ?? [];
  const activePaths = kindLayers
    .map((layer) => manifest.layers[layer]?.path)
    .filter((p) => p !== undefined)
    .flatMap((p) => expandBraces(normalizeRelPath(p)).map(normalizeRelPath));
  const hasCatchAllLayer = activePaths.some((p) => p === "" || p === "*");
  const absentPaths = absentLayersForKind(sortedLayers(manifest.layers), kindLayers).map(([, rule]) => rule.path);
  const claimedPaths = [...activePaths, ...absentPaths].map((lp) => joinPosix("src", lp));
  const conflicting = Object.entries(pkgRule.areas ?? {})
    .filter(([areaName, areaRule]) => {
      if (areaName === "entry" || areaRule.path === undefined || isFilePattern(areaRule.path)) {
        return false;
      }
      const norm = normalizeRelPath(areaRule.path).replace(/(?:\/\*\*)+$/, "");
      return norm === "src" || hasCatchAllLayer || claimedPaths.some((lp) => pathsOverlap(norm, lp));
    })
    .map(([areaName]) => areaName);
  if (conflicting.length > 0) {
    problems.push(
      `${pkgName}/${ctxName}: root context cannot share the package with areas (${conflicting.join(", ")})`
    );
  }
}

function checkContextEntry(pkgName, pkgRule, ctxName, ctxRule, contextCount, manifest, problems) {
  if (isRootContext(ctxRule)) {
    if (contextCount > 1) {
      problems.push(`${pkgName}/${ctxName}: root context (directory ".") must be the only context in the package`);
    }
    checkRootContextAreas(pkgName, pkgRule, ctxName, ctxRule, manifest, problems);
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
      } else if (!Object.hasOwn(manifest.layers, target)) {
        problems.push(`layer "${layerName}": imports unknown layer "${target}"`);
      }
    }
    checkWorkspaceAccess(`layer "${layerName}"`, layerRule.workspace, manifest, problems);
    for (const hiddenSpec of layerRule.hidden ?? []) {
      const parsed = normalizeHiddenEntry(manifest.packages, hiddenSpec);
      if (!Object.hasOwn(manifest.packages, parsed.package)) {
        problems.push(`layer "${layerName}": hidden references unknown package "${hiddenSpec}"`);
        continue;
      }
      if (parsed.subpath !== undefined) {
        const targetExports = normalizeExports(manifest.packages[parsed.package].exports);
        if (targetExports !== undefined && !Object.hasOwn(targetExports, parsed.subpath)) {
          problems.push(
            `layer "${layerName}": hidden subpath "${parsed.subpath}" is not exported by ${parsed.package}`
          );
        }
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
    if (areaRule.path === undefined || areaRule.path === "") {
      if (!(areaName === "entry" && (pkgRule.entries?.length ?? 0) > 0)) {
        problems.push(`${pkgName}: area "${areaName}" requires a path`);
      }
    }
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
  const layoutSpec = buildPackageLayoutSpec(manifest, pkgName);
  const sourceFiles = [];
  const testFiles = [];
  const testDirGlobs = testBoundaryConfig(manifest)?.testDirs.map((dir) => `${srcRel}/**/${dir}/**`) ?? [];
  walkSourceFiles(join(manifest.root, srcRel), srcRel, sourceFiles, layoutSpec !== undefined ? testFiles : undefined, testDirGlobs);
  for (const file of sourceFiles) {
    const scope = scopeOf(scopes, file);
    if (scope === undefined || scope.undeclared === true) {
      problems.push(`${pkgName}: uncovered source file ${file}`);
    } else if (scope.layer === "absent") {
      problems.push(
        `${pkgName}: source file ${file} is in layer "${scope.layerPath ?? scope.layerName}/" disallowed by kind "${scope.contextKind}"`
      );
    } else if (layoutSpec !== undefined) {
      const layoutProblem = checkFileLayout(file, layoutSpec);
      if (layoutProblem !== undefined) {
        problems.push(`${pkgName}: ${layoutProblem}`);
      }
    }
  }
  if (layoutSpec !== undefined) {
    const existingSources = new Set(sourceFiles);
    for (const testFile of testFiles) {
      const owner = resolveLayoutOwner(testFile, layoutSpec, { isTest: true, existingSources });
      if (owner?.layer === "absent") {
        problems.push(
          `${pkgName}: test file ${testFile} is in layer "${owner.layerPath ?? owner.layerName}/" disallowed by kind "${owner.contextKind}"`
        );
      } else {
        const layoutProblem = checkFileLayout(testFile, layoutSpec, { isTest: true, existingSources });
        if (layoutProblem !== undefined) {
          problems.push(`${pkgName}: ${layoutProblem}`);
        }
      }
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

function checkWorkspaceMembers(manifest, ignoreFolders, problems) {
  const matchers = ignoreFolders.map((pattern) => {
    const clean = pattern.replaceAll("\\", "/").replace(/\/+$/, "");
    const norm = pkgDir(pattern).replace(/(?:\/\*\*)+$/, "");
    return { pattern, norm, isRoot: clean === "." || clean === "./", matched: false };
  });
  const before = problems.length;
  const workspacePackages = discoverWorkspacePackages(manifest.root, problems);
  if (problems.length > before) {
    return;
  }
  for (const { name, folder } of workspacePackages) {
    const normFolder = pkgDir(folder);
    let ignored = false;
    for (const entry of matchers) {
      const matches = entry.isRoot
        ? normFolder === ""
        : entry.norm !== "" &&
          (normFolder === entry.norm ||
            matchesGlob(normFolder, entry.norm) ||
            matchesGlob(normFolder, `${entry.norm}/**`));
      if (matches) {
        entry.matched = true;
        ignored = true;
      }
    }
    if (Object.hasOwn(manifest.packages, name)) {
      if (ignored) {
        problems.push(`${name}: declared package folder (${folder}) matches ignoreFolders`);
      }
    } else if (!ignored) {
      problems.push(`undeclared workspace package ${name} (${folder})`);
    }
  }
  for (const entry of matchers) {
    if (!entry.matched) {
      problems.push(`checkManifest: ignoreFolders pattern "${entry.pattern}" matched no workspace package`);
    }
  }
}

/**
 * Validates a boundary manifest against the repository on disk: workspace packages vs `packages`, `package.json`
 * dependencies vs `dependsOn`/`external`/`bundledExternal`, acyclic package and context graphs, declared entries and
 * facade existence, and full coverage of source files under each package's `src/`.
 */
export function checkManifest(manifest, options = {}) {
  const problems = [];
  checkGlobalRefs(manifest, problems);
  validateManifestLayouts(manifest, problems);
  validateTestBoundaries(manifest, problems);
  checkWorkspaceMembers(manifest, options.ignoreFolders ?? [], problems);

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
