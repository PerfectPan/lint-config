import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function parseInlineList(raw) {
  return raw
    .split(",")
    .map((item) => item.trim().replace(/^(['"])(.*)\1$/, "$2"))
    .filter((item) => item !== "");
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
      const inlineMatch = /^packages\s*:\s*\[(.*)\]\s*$/.exec(line);
      if (inlineMatch !== null) {
        return parseInlineList(inlineMatch[1]);
      }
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
    const cleanPattern = pattern.replaceAll("\\", "/").replace(/\/+$/, "");
    if (cleanPattern === "." || cleanPattern === "./") {
      if (!negatives.includes(".") && !negatives.includes("./") && existsSync(join(root, "package.json"))) {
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
    .map((folder) => {
      const manifest = readJson(join(root, folder, "package.json"));
      return { name: manifest.name, folder };
    });
}

export function discoverWorkspacePackages(root) {
  const pnpmWorkspace = join(root, "pnpm-workspace.yaml");
  if (existsSync(pnpmWorkspace)) {
    return expandWorkspaceGlobs(root, parsePnpmWorkspaceGlobs(readFileSync(pnpmWorkspace, "utf8")));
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
