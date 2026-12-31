import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { checkFileLayout } from "../layout.js";

const realRootCache = new Map();

// Resolve symlinks (e.g. macOS /var -> /private/var) even when a path sits under a non-existent directory.
function realFilePath(filePath) {
  const abs = resolve(filePath);
  const parts = [];
  let cursor = abs;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      return abs;
    }
    parts.unshift(basename(cursor));
    cursor = parent;
  }
  return join(realpathSync.native(cursor), ...parts);
}

function getRealRoot(root) {
  let cached = realRootCache.get(root);
  if (cached === undefined) {
    const resolved = realFilePath(root);
    if (existsSync(root)) {
      realRootCache.set(root, resolved);
    }
    cached = resolved;
  }
  return cached;
}

function isInside(rel) {
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function toRepoRelative(root, filename) {
  const absFile = resolve(filename);
  const logical = relative(resolve(root), absFile).split(sep).join("/");
  if (isInside(logical)) {
    return logical;
  }
  const realRoot = getRealRoot(root);
  const realRootLogicalFile = relative(realRoot, absFile).split(sep).join("/");
  if (isInside(realRootLogicalFile)) {
    return realRootLogicalFile;
  }
  // Walk logical ancestors upward without dereferencing inner symlinks so /var <-> /private/var works both ways.
  // Keep the outermost ancestor matching realRoot so an inner symlink back to root preserves its relative prefix.
  let cursor = dirname(absFile);
  const tail = [basename(absFile)];
  let matchedRel;
  for (;;) {
    if (existsSync(cursor) && realpathSync.native(cursor) === realRoot) {
      matchedRel = tail.join("/");
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      break;
    }
    tail.unshift(basename(cursor));
    cursor = parent;
  }
  if (matchedRel !== undefined) {
    return matchedRel;
  }
  return relative(realRoot, realFilePath(filename)).split(sep).join("/");
}

export default {
  meta: {
    name: "boundary-layout"
  },
  rules: {
    path: {
      meta: {
        type: "problem",
        docs: {
          description: "Enforce declarative layer directory layouts and forbid internal index barrels."
        },
        schema: [
          {
            type: "object",
            properties: {
              root: { type: "string" },
              spec: { type: "object" }
            },
            required: ["root", "spec"],
            additionalProperties: false
          }
        ]
      },
      create(context) {
        const option = context.options?.[0];
        if (!option?.root || !option?.spec) {
          return {};
        }
        return {
          Program(node) {
            const filename = context.filename ?? context.getFilename?.();
            if (!filename || filename === "<input>") {
              return;
            }
            const relFile = toRepoRelative(option.root, filename);
            const message = checkFileLayout(relFile, option.spec);
            if (message !== undefined) {
              context.report({ node, message });
            }
          }
        };
      }
    }
  }
};
