import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function parseInlineList(raw) {
  const items = [];
  let current = "";
  let quote = undefined;
  let braceDepth = 0;
  for (const ch of raw) {
    if (quote !== undefined) {
      current += ch;
      if (ch === quote) {
        quote = undefined;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === "{") {
      braceDepth += 1;
      current += ch;
    } else if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      current += ch;
    } else if (ch === "," && braceDepth === 0) {
      items.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  items.push(current);
  return items.map((item) => item.trim().replace(/^(['"])(.*)\1$/, "$2")).filter((item) => item !== "");
}

function findFlowClose(text) {
  let quote = undefined;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote !== undefined) {
      if (ch === quote) {
        quote = undefined;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      if (depth === 0) {
        return i;
      }
      depth -= 1;
    }
  }
  return -1;
}

function parsePnpmWorkspaceGlobs(text) {
  const globs = [];
  let inPackages = false;
  let flowBuffer = undefined;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, "").trimEnd();
    if (line.trim() === "" || line.trim().startsWith("#")) {
      continue;
    }
    if (flowBuffer !== undefined) {
      flowBuffer += `,${line.trim()}`;
      const end = findFlowClose(flowBuffer);
      if (end >= 0) {
        return parseInlineList(flowBuffer.slice(0, end));
      }
      continue;
    }
    if (!inPackages) {
      const flowStart = /^packages\s*:\s*\[(.*)$/.exec(line);
      if (flowStart !== null) {
        const rest = flowStart[1];
        const end = findFlowClose(rest);
        if (end >= 0) {
          return parseInlineList(rest.slice(0, end));
        }
        flowBuffer = rest;
        continue;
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
