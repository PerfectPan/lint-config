import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const TS_PACKAGE_NAMES = ["typescript", "@typescript/native"];
const TS7_SUBPATH_PAIRS = [
  ["sync", "ast"],
  ["unstable/sync", "unstable/ast"]
];

function tryResolveTs7Pair(req, pkgName, pkgDir) {
  const isInsidePkg = (resolved) => {
    const rel = relative(pkgDir, resolved);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  };
  for (const [syncSub, astSub] of TS7_SUBPATH_PAIRS) {
    try {
      const syncPath = req.resolve(`${pkgName}/${syncSub}`);
      const astPath = req.resolve(`${pkgName}/${astSub}`);
      if (isInsidePkg(syncPath) && isInsidePkg(astPath)) {
        return { syncPath, astPath };
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

function resolveTypescriptBackend(root, absTsconfigs) {
  const candidates = [...absTsconfigs, join(root, "package.json"), import.meta.url];
  for (const candidate of candidates) {
    let req;
    try {
      req = createRequire(candidate);
    } catch {
      continue;
    }
    let foundTypescriptPkg = false;
    for (const pkgName of TS_PACKAGE_NAMES) {
      let pkgJsonPath;
      try {
        pkgJsonPath = req.resolve(`${pkgName}/package.json`);
      } catch {
        continue;
      }
      foundTypescriptPkg = true;
      const resolved = tryResolveTs7Pair(req, pkgName, dirname(pkgJsonPath));
      if (resolved) {
        return { foundTypescriptPkg: true, ...resolved };
      }
    }
    if (foundTypescriptPkg) {
      return { foundTypescriptPkg: true };
    }
  }
  return { foundTypescriptPkg: false };
}

function classifyType(type, sync, checker) {
  if (!type || sync.isErrorType(type)) {
    return undefined;
  }
  const { TypeFlags } = sync;
  if ((type.flags & TypeFlags.Any) !== 0) {
    return "any";
  }
  if ((type.flags & TypeFlags.Unknown) !== 0) {
    return "unknown";
  }
  if ((type.flags & TypeFlags.TypeParameter) !== 0) {
    const base = checker.getBaseConstraintOfType(type);
    if (base && sync.isErrorType(base)) {
      return undefined;
    }
    if (!base || (base.flags & TypeFlags.Unknown) !== 0) {
      return "unknown";
    }
    if ((base.flags & TypeFlags.Any) !== 0) {
      return "any";
    }
  }
  if ((type.flags & TypeFlags.Union) !== 0) {
    let seen;
    for (const member of type.getTypes() ?? []) {
      const label = classifyType(member, sync, checker);
      if (label === "any") {
        return "any";
      }
      if (label === "unknown") {
        seen = "unknown";
      }
    }
    return seen;
  }
  return undefined;
}

function analyzeTs7Project(project, sync, ast, onSourceFile) {
  const { program, checker } = project;
  const fileNames = [...program.getSourceFileNames()].sort((a, b) => a.localeCompare(b));
  for (const fileName of fileNames) {
    const sf = program.getSourceFile(fileName);
    if (
      !sf ||
      sf.isDeclarationFile ||
      program.isSourceFileFromExternalLibrary(sf) ||
      program.isSourceFileDefaultLibrary(sf)
    ) {
      continue;
    }
    onSourceFile(sf, ast.SyntaxKind, (targets) =>
      checker.getTypeAtLocation(targets).map((type) => classifyType(type, sync, checker))
    );
  }
}

async function runTs7Backend(syncPath, astPath, root, absTsconfigs, onSourceFile, problems) {
  const sync = await import(pathToFileURL(syncPath).href);
  const ast = await import(pathToFileURL(astPath).href);
  const api = new sync.API({ cwd: root });

  try {
    const snap =
      typeof api.createSnapshot === "function"
        ? api.createSnapshot({ openProjects: absTsconfigs })
        : api.updateSnapshot({ openProjects: absTsconfigs });
    try {
      for (const cfgPath of absTsconfigs) {
        const project =
          typeof snap.getConfiguredProject === "function"
            ? snap.getConfiguredProject(cfgPath)
            : snap.getProject(cfgPath);
        if (!project) {
          problems.push(`${cfgPath}: failed to load project with TypeScript 7`);
          continue;
        }
        const configDiagnostics = project.program.getConfigFileParsingDiagnostics?.() ?? [];
        for (const diagnostic of configDiagnostics) {
          problems.push(`${cfgPath}: ${diagnostic.text}`);
        }
        analyzeTs7Project(project, sync, ast, onSourceFile);
      }
    } finally {
      snap.dispose();
    }
  } finally {
    api.close();
  }
}

export async function runWithTypescriptBackend(root, absTsconfigs, onSourceFile, problems) {
  const { foundTypescriptPkg, syncPath, astPath } = resolveTypescriptBackend(root, absTsconfigs);
  if (!syncPath || !astPath) {
    if (!foundTypescriptPkg) {
      problems.push('unknown-data: could not resolve peer dependency "typescript" (>=7.0.2)');
    } else {
      problems.push(
        'unknown-data: resolved "typescript" package does not expose sync or unstable/sync (requires TypeScript >=7.0.2)'
      );
    }
    return;
  }
  await runTs7Backend(syncPath, astPath, root, absTsconfigs, onSourceFile, problems);
}
