import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

function resolveTypescript(root, absTsconfigs) {
  const candidates = [...absTsconfigs, join(root, "package.json"), import.meta.url];
  for (const candidate of candidates) {
    try {
      const req = createRequire(candidate);
      req.resolve("typescript");
      return req;
    } catch {
      continue;
    }
  }
  return undefined;
}

function classifyType(type, TypeFlags, isError, getBaseConstraint, getUnionMembers) {
  if (!type || isError(type)) {
    return undefined;
  }
  if ((type.flags & TypeFlags.Any) !== 0) {
    return "any";
  }
  if ((type.flags & TypeFlags.Unknown) !== 0) {
    return "unknown";
  }
  if ((type.flags & TypeFlags.TypeParameter) !== 0) {
    const base = getBaseConstraint(type);
    if (base && isError(base)) {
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
    for (const member of getUnionMembers(type)) {
      const label = classifyType(member, TypeFlags, isError, getBaseConstraint, getUnionMembers);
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
    onSourceFile(sf, ast.SyntaxKind, (targets) => {
      const types = checker.getTypeAtLocation(targets);
      return types.map((type) =>
        classifyType(
          type,
          sync.TypeFlags,
          (candidate) => sync.isErrorType(candidate),
          (typeParam) => checker.getBaseConstraintOfType(typeParam),
          (union) => union.getTypes() ?? []
        )
      );
    });
  }
}

async function runTs7Backend(req, root, absTsconfigs, onSourceFile, problems) {
  const syncPath = req.resolve("typescript/unstable/sync");
  const astPath = req.resolve("typescript/unstable/ast");
  const sync = await import(pathToFileURL(syncPath).href);
  const ast = await import(pathToFileURL(astPath).href);
  const api = new sync.API({ cwd: root });

  try {
    const snap = api.updateSnapshot({ openProjects: absTsconfigs });
    try {
      for (const cfgPath of absTsconfigs) {
        const project = snap.getProject(cfgPath);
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

function formatDiagnostic(ts, diagnostic) {
  return ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
}

function runTs6Backend(req, absTsconfigs, onSourceFile, problems) {
  const ts = req("typescript");
  if (typeof ts?.createProgram !== "function") {
    problems.push('unknown-data: resolved "typescript" package does not expose createProgram or unstable/sync');
    return;
  }

  for (const cfgPath of absTsconfigs) {
    const cfg = ts.readConfigFile(cfgPath, ts.sys.readFile);
    if (cfg.error) {
      problems.push(`${cfgPath}: ${formatDiagnostic(ts, cfg.error)}`);
      continue;
    }
    const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, dirname(cfgPath));
    for (const error of parsed.errors) {
      problems.push(`${cfgPath}: ${formatDiagnostic(ts, error)}`);
    }
    const program = ts.createProgram(parsed.fileNames, parsed.options);
    const checker = program.getTypeChecker();
    const sourceFiles = [...program.getSourceFiles()].sort((a, b) => a.fileName.localeCompare(b.fileName));
    for (const sf of sourceFiles) {
      if (
        sf.isDeclarationFile ||
        program.isSourceFileFromExternalLibrary(sf) ||
        program.isSourceFileDefaultLibrary(sf)
      ) {
        continue;
      }
      onSourceFile(sf, ts.SyntaxKind, (targets) =>
        targets.map((target) =>
          classifyType(
            checker.getTypeAtLocation(target),
            ts.TypeFlags,
            (candidate) => candidate.intrinsicName === "error",
            (typeParam) => checker.getBaseConstraintOfType(typeParam),
            (union) => union.types
          )
        )
      );
    }
  }
}

export async function runWithTypescriptBackend(root, absTsconfigs, onSourceFile, problems) {
  const req = resolveTypescript(root, absTsconfigs);
  if (!req) {
    problems.push('unknown-data: could not resolve peer dependency "typescript" (>=6.0.2)');
    return;
  }
  const tsPkgDir = dirname(req.resolve("typescript/package.json"));
  const isInsideTsPkg = (resolved) => {
    const rel = relative(tsPkgDir, resolved);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  };
  let hasTs7 = false;
  try {
    hasTs7 =
      isInsideTsPkg(req.resolve("typescript/unstable/sync")) && isInsideTsPkg(req.resolve("typescript/unstable/ast"));
  } catch {
    hasTs7 = false;
  }
  if (hasTs7) {
    await runTs7Backend(req, root, absTsconfigs, onSourceFile, problems);
    return;
  }
  runTs6Backend(req, absTsconfigs, onSourceFile, problems);
}
