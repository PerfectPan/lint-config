import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage", "tmp"]);

let freshCounter = 0;

/** Generate a unique file path in the directory of `path` so a case keeps its scope without touching real files. */
export function fresh(path, extension = "ts") {
  freshCounter += 1;
  const dir = dirname(path);
  const file = `case-${freshCounter}.${extension}`;
  return dir === "." ? file : `${dir}/${file}`;
}

export function allowed(name, pkg, path, source) {
  return { name, pkg, path, source, expected: [] };
}

export function rejects(name, pkg, path, source, rule, ...more) {
  const expected = typeof rule === "string" ? [rule, ...more] : [...rule, ...more];
  return { name, pkg, path, source, expected };
}

function pkgDirOf(entry) {
  return entry.pkg.replaceAll("\\", "/").replace(/^\.\/+|\/+$/g, "");
}

function relPathOf(entry) {
  return entry.path.replaceAll("\\", "/").replace(/^\.\//, "");
}

function caseFilePath(entry) {
  const rel = relPathOf(entry);
  const pkg = pkgDirOf(entry);
  return pkg === "" || pkg === "." ? rel : `${pkg}/${rel}`;
}

function ruleOf({ code = "", message = "", help = "" }) {
  if (code.startsWith("typescript(")) {
    return undefined;
  }
  const isBoundaryRule =
    code === "" ||
    code.startsWith("boundaries(") ||
    code.startsWith("eslint-js(") ||
    code === "eslint(no-restricted-imports)" ||
    code === "eslint(no-restricted-globals)";
  if (isBoundaryRule) {
    const tagged = /^\[([a-z0-9-]+)\]/.exec(message)?.[1] ?? /\[([a-z0-9-]+)\]/.exec(`${message}\n${help}`)?.[1];
    if (tagged !== undefined) {
      return tagged;
    }
  }
  if (code.endsWith("(no-nodejs-modules)")) {
    return "node-builtin";
  }
  if (code.endsWith("(no-restricted-globals)")) {
    return "globals";
  }
  return code === "" ? "parse" : `other:${code}`;
}

function batchCases(cases, perPackage) {
  const batches = [];
  for (const [index, entry] of cases.entries()) {
    const pkg = pkgDirOf(entry);
    const file = caseFilePath(entry);
    const batch = batches.find(
      (candidate) =>
        (!perPackage || pkgDirOf(candidate[0].entry) === pkg) &&
        !candidate.some((other) => caseFilePath(other.entry) === file)
    );
    if (batch === undefined) {
      batches.push([{ index, entry }]);
    } else {
      batch.push({ index, entry });
    }
  }
  return batches;
}

function walkCopy(srcDir, dstDir) {
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const src = join(srcDir, entry.name);
    const dst = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(dst, { recursive: true });
      walkCopy(src, dst);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      cpSync(src, dst, { recursive: true });
    }
  }
}

function copyFiles(root, copy) {
  let listed;
  try {
    listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"]
    });
  } catch {
    walkCopy(root, copy);
    return;
  }
  for (const entry of listed.split("\0")) {
    if (entry === "") {
      continue;
    }
    const src = join(root, entry);
    if (existsSync(src)) {
      const dst = join(copy, entry);
      mkdirSync(dirname(dst), { recursive: true });
      cpSync(src, dst, { recursive: true });
    }
  }
}

function linkNodeModules(root, copy) {
  const visit = (relDir) => {
    const absDir = relDir === "" ? root : join(root, relDir);
    const nm = join(absDir, "node_modules");
    const dstNm = relDir === "" ? join(copy, "node_modules") : join(copy, relDir, "node_modules");
    if (existsSync(nm) && !existsSync(dstNm)) {
      mkdirSync(dirname(dstNm), { recursive: true });
      symlinkSync(nm, dstNm);
    }
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) {
        continue;
      }
      visit(relDir === "" ? entry.name : `${relDir}/${entry.name}`);
    }
  };
  visit("");
}

function findPackageJsonFrom(entryPath) {
  let dir = dirname(entryPath);
  for (;;) {
    const candidate = join(dir, "package.json");
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, "utf8"));
      if (parsed.name === "vite-plus") {
        return { pkgJsonPath: candidate, pkg: parsed };
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

function resolveVpFromBase(base) {
  const req = createRequire(base);
  try {
    const pkgJsonPath = req.resolve("vite-plus/package.json");
    return { pkgJsonPath, pkg: JSON.parse(readFileSync(pkgJsonPath, "utf8")) };
  } catch {
    return findPackageJsonFrom(req.resolve("vite-plus"));
  }
}

function resolveVpBin(runCwd, copy, root) {
  const bases = [
    pathToFileURL(join(runCwd, "package.json")).href,
    pathToFileURL(join(copy, "package.json")).href,
    pathToFileURL(join(root, "package.json")).href,
    import.meta.url
  ];
  let lastError;
  for (const base of new Set(bases)) {
    try {
      const found = resolveVpFromBase(base);
      if (found === undefined) {
        continue;
      }
      const relBin = typeof found.pkg.bin === "string" ? found.pkg.bin : found.pkg.bin?.vp;
      if (typeof relBin === "string") {
        return join(dirname(found.pkgJsonPath), relBin);
      }
      lastError = new Error(`Cannot locate vp binary from ${found.pkgJsonPath}`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("Cannot locate vite-plus package");
}

function wrapConfig(copy, configFile) {
  const target = join(copy, configFile);
  if (!existsSync(target)) {
    throw new Error(`Cannot wrap missing config file: ${configFile}`);
  }
  const backupName = `repository.${configFile.replaceAll("/", "_")}`;
  const backup = join(dirname(target), backupName);
  const relImport = `./${backupName.replace(/\.ts$/, ".js")}`;
  renameSync(target, backup);
  // Boundary rules inspect syntax and resolved modules without types; disabling typeAware/typeCheck avoids rebuilding
  // a TypeScript program on every batch and prevents unrelated compiler diagnostics from slowing or masking runs.
  writeFileSync(
    target,
    [
      `import rawConfig from ${JSON.stringify(relImport)};`,
      "const disableTypeAware = (cfg) => ({",
      "  ...cfg,",
      "  lint: {",
      "    ...cfg.lint,",
      "    options: { ...cfg.lint?.options, typeAware: false, typeCheck: false }",
      "  }",
      "});",
      'export default typeof rawConfig === "function" ? async (env) => disableTypeAware(await rawConfig(env)) : disableTypeAware(rawConfig);',
      ""
    ].join("\n")
  );
}

function parseReport(stdout) {
  const jsonStart = stdout.indexOf("{");
  if (jsonStart < 0) {
    throw new SyntaxError("Missing JSON object in vp lint output");
  }
  const parsed = JSON.parse(stdout.slice(jsonStart));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !Array.isArray(parsed.diagnostics) ||
    typeof parsed.number_of_files !== "number"
  ) {
    throw new SyntaxError("Unexpected vp lint JSON report shape");
  }
  return parsed;
}

function runVpLint(runCwd, copy, root, files, caseNames) {
  let vpBin;
  try {
    vpBin = resolveVpBin(runCwd, copy, root);
  } catch (error) {
    throw new Error(`vp lint could not start: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error
    });
  }
  const result = spawnSync(process.execPath, [vpBin, "lint", "--format", "json", ...files], {
    cwd: runCwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });
  const fail = (reason, cause) =>
    new Error(
      `vp lint ${reason} (status=${result.status}, signal=${result.signal})${caseNames.map((name) => `\n  case: ${name}`).join("")}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
      cause === undefined ? undefined : { cause }
    );
  if (result.error !== undefined) {
    throw fail("could not start", result.error);
  }
  let report;
  try {
    report = parseReport(result.stdout);
  } catch (error) {
    throw fail("did not return a valid JSON report", error);
  }
  const diagnostics = report.diagnostics.filter((entry) => entry.severity === "error");
  const hasWarnings = report.diagnostics.some((entry) => entry.severity === "warning");
  const validStatus =
    diagnostics.length > 0 ? result.status === 1 : result.status === 0 || (hasWarnings && result.status === 1);
  if (!validStatus || report.number_of_files !== files.length) {
    throw fail(`returned an unexpected status or file count (expected ${files.length}, got ${report.number_of_files})`);
  }
  return diagnostics.map((diagnostic) => ({
    ...diagnostic,
    filename: relative(runCwd, resolve(runCwd, diagnostic.filename)).split(sep).join("/")
  }));
}

/**
 * Creates a framework-agnostic runner that copies the repository into a temporary directory, links `node_modules`,
 * disables type-aware linting in the copy, and runs non-conflicting case batches through `vp lint --format json`.
 */
export function createCaseRunner({ root, prepare, configFile = "vite.config.ts", perPackage = false }) {
  const realRoot = realpathSync.native(root);
  let copyDir;
  let initialized = false;
  const wrappedDirs = new Set();

  async function ensureCopy() {
    if (initialized) {
      return copyDir;
    }
    copyDir = realpathSync.native(mkdtempSync(join(tmpdir(), "boundary-cases-")));
    try {
      copyFiles(realRoot, copyDir);
      linkNodeModules(realRoot, copyDir);
      if (prepare !== undefined) {
        await prepare(copyDir);
      }
      if (!perPackage) {
        wrapConfig(copyDir, configFile);
        wrappedDirs.add(copyDir);
      }
      initialized = true;
      return copyDir;
    } catch (error) {
      rmSync(copyDir, { recursive: true, force: true });
      copyDir = undefined;
      wrappedDirs.clear();
      throw error;
    }
  }

  return {
    async run(cases) {
      const copy = await ensureCopy();
      const resultsByIndex = new Map();
      for (const batch of batchCases(cases, perPackage)) {
        const pkg = perPackage ? pkgDirOf(batch[0].entry) : "";
        const runCwd = perPackage && pkg !== "" && pkg !== "." ? join(copy, pkg) : copy;
        if (perPackage && !wrappedDirs.has(runCwd)) {
          wrapConfig(runCwd, configFile);
          wrappedDirs.add(runCwd);
        }
        const undo = [];
        try {
          for (const { entry } of batch) {
            const absFile = join(copy, caseFilePath(entry));
            if (existsSync(absFile)) {
              const original = readFileSync(absFile, "utf8");
              writeFileSync(absFile, `${original}\n${entry.source}\n`);
              undo.push(() => writeFileSync(absFile, original));
            } else {
              const created = mkdirSync(dirname(absFile), { recursive: true });
              writeFileSync(absFile, `${entry.source}\n`);
              undo.push(() => rmSync(created ?? absFile, { recursive: true, force: true }));
            }
          }
          const files = batch.map(({ entry }) => (perPackage ? relPathOf(entry) : caseFilePath(entry)));
          const diagnostics = runVpLint(
            runCwd,
            copy,
            realRoot,
            files,
            batch.map(({ entry }) => entry.name)
          );
          for (const { index, entry } of batch) {
            const file = perPackage ? relPathOf(entry) : caseFilePath(entry);
            const own = diagnostics.filter((diagnostic) => diagnostic.filename === file);
            const reported = [...new Set(own.map(ruleOf).filter((tag) => tag !== undefined))].toSorted((a, b) =>
              a.localeCompare(b)
            );
            const expected = [...entry.expected].toSorted((a, b) => a.localeCompare(b));
            const passed = reported.length === expected.length && reported.every((tag, idx) => tag === expected[idx]);
            resultsByIndex.set(index, { case: entry, reported, passed, diagnostics: own });
          }
        } finally {
          for (const restore of undo.toReversed()) {
            restore();
          }
        }
      }
      return cases.map((_, index) => resultsByIndex.get(index));
    },
    close() {
      if (copyDir !== undefined) {
        rmSync(copyDir, { recursive: true, force: true });
        copyDir = undefined;
        initialized = false;
        wrappedDirs.clear();
      }
    }
  };
}
