import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function parsePnpmWorkspaceGlobs(text, problems = []) {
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
      } else if (/^packages\s*:/.test(line)) {
        problems.push('pnpm-workspace.yaml: inline "packages:" value is not supported; use a block list ("- ...")');
        return [];
      }
      continue;
    }
    if (!/^\s*-\s+/.test(line)) {
      if (/^\s/.test(line)) {
        problems.push('pnpm-workspace.yaml: inline "packages:" value is not supported; use a block list ("- ...")');
        return [];
      }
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
  const cleanNegatives = negatives.map((pattern) => pattern.replaceAll("\\", "/").replace(/\/+$/, ""));
  const dirs = new Set();
  for (const pattern of positives) {
    const cleanPattern = pattern.replaceAll("\\", "/").replace(/\/+$/, "");
    if (cleanPattern === ".") {
      if (!cleanNegatives.includes(".") && existsSync(join(root, "package.json"))) {
        dirs.add(".");
      }
      continue;
    }
    for (const match of globSync(pattern, {
      cwd: root,
      exclude: [...negatives, "**/node_modules/**"]
    })) {
      const normalized = match.replaceAll("\\", "/").replace(/\/+$/, "");
      if (existsSync(join(root, normalized, "package.json"))) {
        dirs.add(normalized);
      }
    }
  }
  return [...dirs]
    .toSorted((left, right) => left.localeCompare(right))
    .flatMap((folder) => {
      const manifest = readJson(join(root, folder, "package.json"));
      return manifest.name === undefined ? [] : [{ name: manifest.name, folder }];
    });
}

export function discoverWorkspacePackages(root, problems = []) {
  const pnpmWorkspace = join(root, "pnpm-workspace.yaml");
  if (existsSync(pnpmWorkspace)) {
    return expandWorkspaceGlobs(root, parsePnpmWorkspaceGlobs(readFileSync(pnpmWorkspace, "utf8"), problems));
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
