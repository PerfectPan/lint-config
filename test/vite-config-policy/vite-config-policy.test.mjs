import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import { checkViteConfigPolicy } from "../../vite-config-policy/index.js";
import { defineLint, fmt, lint } from "../../vite-plus.js";

const vitePlusUrl = pathToFileURL(resolve(import.meta.dirname, "../../vite-plus.js")).href;
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function makeRepo(files) {
  const root = mkdtempSync(join(tmpdir(), "vite-config-policy-"));
  roots.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(root, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content);
  }
  return root;
}

const cleanConfig = () => ({
  fmt: structuredClone(fmt),
  lint: structuredClone(lint)
});

function hasProblem(problems, substring) {
  assert.ok(
    problems.some((problem) => problem.includes(substring)),
    `expected problem containing ${JSON.stringify(substring)}, got:\n${problems.map((p) => `  - ${p}`).join("\n")}`
  );
}

describe("checkViteConfigPolicy", () => {
  it("passes on a clean single-config repo with zero options via ESM import fallback", async () => {
    const root = makeRepo({
      "vite.config.ts": `import { defineLint, fmt } from ${JSON.stringify(vitePlusUrl)};\nexport default { fmt: { ...fmt }, lint: defineLint() };\n`
    });
    const result = await checkViteConfigPolicy({ root });
    assert.deepEqual(result, { configs: ["vite.config.ts"], problems: [] });
  });

  it("supports function-returning default exports (ESM fallback)", async () => {
    const root = makeRepo({
      "vite.config.ts": `import { defineLint, fmt } from ${JSON.stringify(vitePlusUrl)};\nexport default ({ command, mode }) => ({ fmt: { ...fmt }, lint: defineLint({ ignorePatterns: [command, mode] }) });\n`
    });
    const result = await checkViteConfigPolicy({ root });
    assert.deepEqual(result, { configs: ["vite.config.ts"], problems: [] });
  });

  it("allows extra fmt/lint ignorePatterns, extra error rules, extra jsPlugins, and clean sub-package configs", async () => {
    const root = makeRepo({
      "vite.config.ts": "",
      "apps/cli/vite.config.ts": ""
    });
    const rootCfg = {
      fmt: { ...structuredClone(fmt), ignorePatterns: [...fmt.ignorePatterns, "dist/**", "*.md"] },
      lint: defineLint({
        ignorePatterns: ["dist/**", "generated/**"],
        jsPlugins: ["custom-eslint-plugin"],
        rules: {
          "vitest/expect-expect": "error",
          "no-console": "error",
          "better-tailwindcss/no-unknown-classes": ["error", { ignore: ["custom-cls"] }]
        },
        overrides: [
          {
            files: ["packages/core/src/**/*.ts"],
            rules: {
              "no-restricted-imports": ["error", { patterns: ["node:*"] }],
              "eslint-js/no-restricted-syntax": ["error", "WithStatement"]
            }
          }
        ]
      })
    };
    const result = await checkViteConfigPolicy({
      root,
      loadConfig: async (filePath) => (filePath.endsWith("apps/cli/vite.config.ts") ? { build: {} } : rootCfg)
    });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.configs, ["vite.config.ts", "apps/cli/vite.config.ts"]);
  });

  it("validates tailwind, shadcn, top-level no-restricted-imports, and nested web configs", async () => {
    const root = makeRepo({
      "vite.config.ts": "",
      "apps/web/vite.config.ts": ""
    });
    const tailwind = { stylesheets: [{ entryPoint: "/repo/apps/web/src/app.css", files: ["src/**/*.tsx"] }] };
    const shadcn = { ui: ["src/components/ui/*.tsx"], elements: ["button"] };
    const restricted = ["error", { paths: [{ name: "node:fs", message: "Use loader." }] }];
    const cfg = {
      fmt: structuredClone(fmt),
      lint: defineLint({ tailwind, shadcn, rules: { "no-restricted-imports": restricted } })
    };
    const result = await checkViteConfigPolicy({
      root,
      configs: {
        "vite.config.ts": { fmt: true, lint: { tailwind, shadcn } },
        "apps/web/vite.config.ts": { fmt: true, lint: { tailwind, shadcn } }
      },
      loadConfig: async () => cfg
    });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.configs, ["vite.config.ts", "apps/web/vite.config.ts"]);
  });

  it("allows narrow allowOverrides and marks them used", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const cfg = {
      fmt: structuredClone(fmt),
      lint: defineLint({
        overrides: [
          { files: ["**/src/components/ui/**/*.tsx"], plugins: ["react"], rules: { "react/no-multi-comp": "off" } },
          { files: ["**/*.test.ts"], rules: { "no-restricted-globals": "off" } }
        ]
      })
    };
    const result = await checkViteConfigPolicy({
      root,
      configs: {
        "vite.config.ts": {
          fmt: true,
          lint: {
            allowOverrides: [
              {
                files: ["**/src/components/ui/**/*.tsx"],
                rules: ["react/no-multi-comp"],
                reason: "Secondary shadcn UI component folder."
              },
              {
                files: ["**/*.test.ts"],
                rules: ["no-restricted-globals"],
                reason: "Tests stub globals directly."
              }
            ]
          }
        }
      },
      loadConfig: async () => cfg
    });
    assert.deepEqual(result.problems, []);
  });

  it("supports explicitly opted-in alternate config extension (vite.config.mjs)", async () => {
    const root = makeRepo({ "vite.config.mjs": "" });
    const result = await checkViteConfigPolicy({
      root,
      configs: { "vite.config.mjs": {} },
      loadConfig: async () => cleanConfig()
    });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.configs, ["vite.config.mjs"]);
  });

  it("rejects standalone tool configs and unlisted alternate vite configs at any depth", async () => {
    const standalone = [
      ".oxlintrc.json",
      "apps/web/.eslintrc.json",
      ".prettierrc",
      ".eslintignore",
      "oxfmt.config.ts",
      "packages/a/eslint.config.js",
      ".prettierignore",
      "vite.config.mjs"
    ];
    const files = { "vite.config.ts": "" };
    for (const file of standalone) {
      files[file] = "";
    }
    const root = makeRepo(files);
    const result = await checkViteConfigPolicy({ root, loadConfig: async () => cleanConfig() });
    for (const file of standalone) {
      hasProblem(result.problems, file);
    }
  });

  it("reports missing configured files and fail-closes when config loading throws", async () => {
    const missingRoot = makeRepo({});
    const missing = await checkViteConfigPolicy({ root: missingRoot });
    hasProblem(missing.problems, "does not exist");

    const brokenRoot = makeRepo({ "vite.config.ts": "" });
    const broken = await checkViteConfigPolicy({
      root: brokenRoot,
      loadConfig: async () => {
        throw new Error("boom");
      }
    });
    hasProblem(broken.problems, "failed to load config: boom");
  });

  it("rejects unlisted sub-package vite.config.ts defining lint or fmt", async () => {
    const root = makeRepo({ "vite.config.ts": "", "apps/cli/vite.config.ts": "" });
    const result = await checkViteConfigPolicy({ root, loadConfig: async () => cleanConfig() });
    hasProblem(result.problems, "apps/cli/vite.config.ts: unlisted vite.config.ts must not define lint");
    hasProblem(result.problems, "apps/cli/vite.config.ts: unlisted vite.config.ts must not define fmt");
  });

  it("rejects fmt style overrides, missing CHANGELOG.*, and catch-all ignores", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const result = await checkViteConfigPolicy({
      root,
      loadConfig: async () => ({
        fmt: {
          printWidth: 100,
          sortPackageJson: false,
          trailingComma: "none",
          singleQuote: true,
          semi: false,
          ignorePatterns: ["**/*"]
        },
        lint: structuredClone(lint)
      })
    });
    hasProblem(result.problems, "fmt.printWidth");
    hasProblem(result.problems, "fmt.singleQuote");
    hasProblem(result.problems, "fmt.semi");
    hasProblem(result.problems, 'missing required pattern "CHANGELOG.*"');
    hasProblem(result.problems, "catch-all pattern");
  });

  it("rejects lint/fmt when policy sets them to false", async () => {
    const root = makeRepo({ "vite.config.ts": "", "apps/sub/vite.config.ts": "" });
    const result = await checkViteConfigPolicy({
      root,
      configs: {
        "vite.config.ts": { fmt: true, lint: true },
        "apps/sub/vite.config.ts": { fmt: false, lint: false }
      },
      loadConfig: async (filePath) =>
        filePath.endsWith("apps/sub/vite.config.ts") ? { fmt: {}, lint: {} } : cleanConfig()
    });
    hasProblem(result.problems, "apps/sub/vite.config.ts: fmt must be omitted");
    hasProblem(result.problems, "apps/sub/vite.config.ts: lint must be omitted");
  });

  it("rejects weakened top-level rules, eslint/ aliases, categories, options, and catch-all lint ignores", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const cfg = cleanConfig();
    cfg.lint.categories = { correctness: "warn" };
    cfg.lint.options.typeAware = false;
    cfg.lint.plugins = cfg.lint.plugins.filter((plugin) => plugin !== "vitest");
    cfg.lint.jsPlugins = ["other-plugin", ...cfg.lint.jsPlugins];
    cfg.lint.ignorePatterns = ["src/**"];
    cfg.lint.rules["typescript/unbound-method"] = "off";
    cfg.lint.rules.complexity = ["error", { max: 40, variant: "modified" }];
    cfg.lint.rules["eslint/complexity"] = "off";
    const result = await checkViteConfigPolicy({ root, loadConfig: async () => cfg });
    hasProblem(result.problems, "lint.categories");
    hasProblem(result.problems, "lint.options");
    hasProblem(result.problems, 'lint.plugins is missing "vitest"');
    hasProblem(result.problems, "lint.jsPlugins");
    hasProblem(result.problems, "lint.ignorePatterns must not include catch-all pattern");
    hasProblem(result.problems, 'lint.rules["typescript/unbound-method"]');
    hasProblem(result.problems, 'lint.rules["complexity"]');
    hasProblem(result.problems, 'lint.rules["eslint/complexity"]');
  });

  it("rejects unauthorized overrides and invalid or stale allowOverrides entries", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const cfg = cleanConfig();
    cfg.lint.overrides.push({
      files: ["src/components/**/*.tsx"],
      plugins: ["react"],
      rules: { "react/no-multi-comp": "off" }
    });
    const result = await checkViteConfigPolicy({
      root,
      configs: {
        "vite.config.ts": {
          fmt: true,
          lint: {
            allowOverrides: [
              { files: ["src/a.tsx"], rules: ["react/no-multi-comp"], reason: "   " },
              { files: ["**/*.tsx"], rules: ["react/no-multi-comp"], reason: "Too broad." },
              { files: ["src/b.ts"], rules: ["complexity"], reason: "Cannot waive locked rule." },
              { files: ["src/c.ts"], rules: ["eslint/complexity"], reason: "Cannot waive aliased locked rule." },
              { files: ["src/unused.ts"], rules: ["no-console"], reason: "Leftover waiver." }
            ]
          }
        }
      },
      loadConfig: async () => cfg
    });
    hasProblem(result.problems, "react/no-multi-comp");
    hasProblem(result.problems, "allowOverrides[0].reason");
    hasProblem(result.problems, "allowOverrides[1].files must not include catch-all pattern");
    hasProblem(result.problems, 'allowOverrides[2].rules must not include locked rule "complexity"');
    hasProblem(result.problems, 'allowOverrides[3].rules must not include locked rule "eslint/complexity"');
    hasProblem(result.problems, "stale allowOverrides entry #4");
  });

  it("detects in-place mutation of imported lint/fmt baselines", () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const policyUrl = pathToFileURL(resolve(import.meta.dirname, "../../vite-config-policy/index.js")).href;
    const script = `
      import { fmt, lint } from ${JSON.stringify(vitePlusUrl)};
      import { checkViteConfigPolicy } from ${JSON.stringify(policyUrl)};
      fmt.printWidth = 80;
      lint.rules.complexity = "off";
      const result = await checkViteConfigPolicy({
        root: ${JSON.stringify(root)},
        loadConfig: async () => ({ fmt, lint })
      });
      console.log(JSON.stringify(result));
    `;
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    const result = JSON.parse(output);
    hasProblem(result.problems, "fmt.printWidth");
    hasProblem(result.problems, 'lint.rules["complexity"]');
  });

  it("respects .gitignore and skips deleted tracked files in Git-backed repos", async () => {
    const root = makeRepo({
      ".gitignore": "ignored/\n",
      "vite.config.ts": "",
      "ignored/.eslintrc.json": "{}",
      "deleted/.prettierrc": "{}"
    });
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", ".gitignore", "vite.config.ts", "deleted/.prettierrc"], { cwd: root });
    unlinkSync(join(root, "deleted/.prettierrc"));
    const result = await checkViteConfigPolicy({ root, loadConfig: async () => cleanConfig() });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.configs, ["vite.config.ts"]);
  });

  it("skips directories listed in ignoreDirs in non-Git roots", async () => {
    const root = makeRepo({
      "vite.config.ts": "",
      "fixtures/.eslintrc.json": "{}"
    });
    const result = await checkViteConfigPolicy({
      root,
      ignoreDirs: ["fixtures"],
      loadConfig: async () => cleanConfig()
    });
    assert.deepEqual(result.problems, []);
  });

  it("does not export runViteConfigPolicy", async () => {
    const mod = await import("../../vite-config-policy/index.js");
    assert.equal("runViteConfigPolicy" in mod, false);
  });
});

describe("checkViteConfigPolicy security regressions", () => {
  it("rejects lint.extends", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const cfg = cleanConfig();
    cfg.lint.extends = ["./extra.json"];
    const result = await checkViteConfigPolicy({ root, loadConfig: async () => cfg });
    hasProblem(result.problems, "lint.extends is not allowed");
  });

  it("normalizes plugin aliases across top-level rules, extra overrides, and allowOverrides", async () => {
    const aliases = [
      "@typescript-eslint/no-unused-vars",
      "@typescript-eslint/no-use-before-define",
      "@typescript-eslint/eslint-plugin/no-unused-vars",
      "typescript/no-unnecessary-condition",
      "typescript/no-unsafe-type-assertion",
      "typescript/no-unused-vars",
      "typescript_eslint/no-unused-vars",
      "eslint-plugin-eslint/complexity",
      "eslint-plugin-typescript/no-unused-vars",
      "eslint-plugin-unicorn/filename-case"
    ];
    const root = makeRepo({ "vite.config.ts": "" });
    const cfg = cleanConfig();
    for (const alias of aliases) {
      cfg.lint.rules[alias] = "error";
    }
    cfg.lint.overrides.push({
      files: ["src/a.ts"],
      rules: {
        ...Object.fromEntries(aliases.map((alias) => [alias, "off"])),
        "eslint-plugin-react/no-multi-comp": ["error", { ignoreStateless: true }],
        "eslint-plugin-react-hooks/no-multi-comp": ["error", { ignoreStateless: true }],
        "react_hooks/no-multi-comp": ["error", { ignoreStateless: true }]
      }
    });
    const result = await checkViteConfigPolicy({
      root,
      configs: {
        "vite.config.ts": {
          fmt: true,
          lint: {
            allowOverrides: aliases
              .filter((alias) => alias !== "eslint-plugin-unicorn/filename-case")
              .map((alias, i) => ({
                files: [`src/a${i}.ts`],
                rules: [alias],
                reason: "Attempt to waive locked rule via alias."
              }))
          }
        }
      },
      loadConfig: async () => cfg
    });
    for (const alias of aliases) {
      hasProblem(result.problems, `lint.rules[${JSON.stringify(alias)}] must not alias baseline rule`);
      hasProblem(result.problems, `rule ${JSON.stringify(alias)}`);
      if (alias !== "eslint-plugin-unicorn/filename-case") {
        hasProblem(result.problems, `must not include locked rule ${JSON.stringify(alias)}`);
      }
    }
    hasProblem(result.problems, 'rule "eslint-plugin-react/no-multi-comp"');
    hasProblem(result.problems, 'rule "eslint-plugin-react-hooks/no-multi-comp"');
    hasProblem(result.problems, 'rule "react_hooks/no-multi-comp"');
  });

  it("protects error rules injected by expected.overrides from being hollowed out", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const tailwind = { stylesheets: [{ entryPoint: "/repo/src/app.css", files: ["src/**/*.tsx"] }] };
    const shadcn = { ui: ["src/components/ui/*.tsx"], elements: ["button"] };
    const cfg = {
      fmt: structuredClone(fmt),
      lint: defineLint({
        tailwind,
        shadcn,
        overrides: [
          {
            files: ["src/components/**/*.tsx"],
            rules: {
              "react/no-multi-comp": ["error", { ignoreStateless: true }],
              "react/forbid-elements": ["error", { forbid: [] }],
              "no-restricted-imports": ["error", { paths: [] }],
              "better-tailwindcss/no-restricted-classes": ["error", { restrict: [] }]
            }
          }
        ]
      })
    };
    const result = await checkViteConfigPolicy({
      root,
      configs: { "vite.config.ts": { fmt: true, lint: { tailwind, shadcn } } },
      loadConfig: async () => cfg
    });
    hasProblem(result.problems, 'rule "react/no-multi-comp"');
    hasProblem(result.problems, 'rule "react/forbid-elements"');
    hasProblem(result.problems, 'rule "no-restricted-imports"');
    hasProblem(result.problems, 'rule "better-tailwindcss/no-restricted-classes"');
  });

  it("rejects structural catch-all globs while allowing non-code ignores and narrow test globs", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const badGlobs = [
      "**/*.{jsx,tsx}",
      "**/*.{tsx,ts}",
      "**/*.*",
      "*.*",
      "*.ts",
      "*.tsx",
      "*.{ts,tsx}",
      "**/*.[jt]sx",
      "/**",
      "**/src/**",
      "**/src/**/*.tsx",
      "**/packages/**",
      "src/**/*.ts"
    ];
    const badFmt = cleanConfig();
    badFmt.fmt.ignorePatterns = ["CHANGELOG.*", "src/**", "*.*", "*.ts", "**/src/**", "**/*.[jt]sx"];
    const badFmtResult = await checkViteConfigPolicy({ root, loadConfig: async () => badFmt });
    for (const glob of ["src/**", "*.*", "*.ts", "**/src/**", "**/*.[jt]sx"]) {
      hasProblem(
        badFmtResult.problems,
        `fmt.ignorePatterns must not include catch-all pattern ${JSON.stringify(glob)}`
      );
    }

    const badAllowResult = await checkViteConfigPolicy({
      root,
      configs: {
        "vite.config.ts": {
          fmt: true,
          lint: {
            allowOverrides: badGlobs.map((glob) => ({
              files: [glob],
              rules: ["react/no-multi-comp"],
              reason: "Too broad."
            }))
          }
        }
      },
      loadConfig: async () => cleanConfig()
    });
    for (const glob of badGlobs) {
      hasProblem(badAllowResult.problems, `must not include catch-all pattern ${JSON.stringify(glob)}`);
    }

    const goodCfg = {
      fmt: { ...structuredClone(fmt), ignorePatterns: ["CHANGELOG.*", "*.md", "**/*.md", "**/*.html"] },
      lint: defineLint({
        overrides: [
          { files: ["**/*.test.{ts,mts,cts,tsx}"], rules: { "no-restricted-globals": "off" } },
          { files: ["*.test.ts"], rules: { "no-console": "off" } }
        ]
      })
    };
    const goodResult = await checkViteConfigPolicy({
      root,
      configs: {
        "vite.config.ts": {
          fmt: true,
          lint: {
            allowOverrides: [
              {
                files: ["**/*.test.{ts,mts,cts,tsx}"],
                rules: ["no-restricted-globals"],
                reason: "Tests stub globals."
              },
              {
                files: ["*.test.ts"],
                rules: ["no-console"],
                reason: "Root tests inspect console output."
              }
            ]
          }
        }
      },
      loadConfig: async () => goodCfg
    });
    assert.deepEqual(goodResult.problems, []);
  });

  it("calls resolveConfigFromFile with only configPath and validates its return value", async () => {
    const root = makeRepo({
      "package.json": JSON.stringify({ name: "stub-repo", private: true }),
      "vite.config.ts": "",
      "node_modules/vite-plus/package.json": JSON.stringify({
        name: "vite-plus",
        version: "1.10.0",
        main: "index.cjs"
      }),
      "node_modules/vite-plus/index.cjs": `
        const fs = require("node:fs");
        const path = require("node:path");
        exports.resolveConfigFromFile = async function resolveConfigFromFile(configFile) {
          fs.writeFileSync(
            path.join(path.dirname(configFile), "resolve-call.json"),
            JSON.stringify({ argCount: arguments.length, configFile })
          );
          return globalThis.__stubResolvedConfig;
        };
      `
    });
    const absConfig = resolve(root, "vite.config.ts");
    const { readFileSync } = await import("node:fs");
    try {
      globalThis.__stubResolvedConfig = cleanConfig();
      const pass = await checkViteConfigPolicy({ root });
      assert.deepEqual(pass.problems, []);
      const call = JSON.parse(readFileSync(join(root, "resolve-call.json"), "utf8"));
      assert.deepEqual(call, { argCount: 1, configFile: absConfig });

      const weak = cleanConfig();
      weak.fmt.singleQuote = true;
      globalThis.__stubResolvedConfig = weak;
      const fail = await checkViteConfigPolicy({ root });
      hasProblem(fail.problems, "fmt.singleQuote");
    } finally {
      delete globalThis.__stubResolvedConfig;
    }
  });

  it("validates malformed local no-restricted-imports and handles single-element arrays with shadcn", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const shadcn = { ui: ["src/components/ui/*.tsx"], elements: ["button"] };
    for (const badRule of [
      ["error", "bad"],
      ["error", { patterns: "bad" }]
    ]) {
      const cfg = cleanConfig();
      cfg.lint.rules["no-restricted-imports"] = badRule;
      const result = await checkViteConfigPolicy({
        root,
        configs: { "vite.config.ts": { fmt: true, lint: { shadcn } } },
        loadConfig: async () => cfg
      });
      hasProblem(result.problems, 'lint.rules["no-restricted-imports"] options must be an object');
    }

    const singleCfg = {
      fmt: structuredClone(fmt),
      lint: defineLint({ shadcn, rules: { "no-restricted-imports": ["error"] } })
    };
    const singleResult = await checkViteConfigPolicy({
      root,
      configs: { "vite.config.ts": { fmt: true, lint: { shadcn } } },
      loadConfig: async () => singleCfg
    });
    assert.deepEqual(singleResult.problems, []);
  });

  it("prevents mutating lint.overrides[0].excludeFiles from tampering with shadcnOverrides", () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const policyUrl = pathToFileURL(resolve(import.meta.dirname, "../../vite-config-policy/index.js")).href;
    const shadcnUrl = pathToFileURL(resolve(import.meta.dirname, "../../shadcn/index.js")).href;
    const script = `
      import { defineLint, fmt, lint } from ${JSON.stringify(vitePlusUrl)};
      import { shadcnOverrides } from ${JSON.stringify(shadcnUrl)};
      import { checkViteConfigPolicy } from ${JSON.stringify(policyUrl)};
      const shadcn = { ui: ["src/components/ui/*.tsx"], elements: ["button"] };
      const cfg = { fmt: structuredClone(fmt), lint: defineLint({ shadcn }) };
      lint.overrides[0].excludeFiles.push("src/**");
      cfg.lint.overrides.find((o) => o.rules?.["react/forbid-elements"]).excludeFiles.push("src/**");
      const result = await checkViteConfigPolicy({
        root: ${JSON.stringify(root)},
        configs: { "vite.config.ts": { fmt: true, lint: { shadcn } } },
        loadConfig: async () => cfg
      });
      console.log(JSON.stringify({ result, leaked: shadcnOverrides(shadcn)[0].excludeFiles.includes("src/**") }));
    `;
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    const { result, leaked } = JSON.parse(output);
    assert.equal(leaked, false);
    hasProblem(result.problems, "must match shared baseline");
  });

  it("reports unused rules per rule in allowOverrides entries", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const cfg = cleanConfig();
    cfg.lint.overrides.push({
      files: ["src/components/**/*.tsx"],
      plugins: ["react"],
      rules: { "react/no-multi-comp": "off" }
    });
    const result = await checkViteConfigPolicy({
      root,
      configs: {
        "vite.config.ts": {
          fmt: true,
          lint: {
            allowOverrides: [
              {
                files: ["src/components/**/*.tsx"],
                rules: ["react/no-multi-comp", "no-console"],
                reason: "Only one rule is actually overridden."
              }
            ]
          }
        }
      },
      loadConfig: async () => cfg
    });
    hasProblem(result.problems, 'stale allowOverrides entry #0 (["no-console"])');
  });

  it("reports a policy problem instead of bypassing .gitignore on unexpected git errors", async () => {
    const root = makeRepo({
      ".gitignore": "ignored/\n",
      "vite.config.ts": "",
      "ignored/.eslintrc.json": "{}"
    });
    execFileSync("git", ["init", "-q"], { cwd: root });
    writeFileSync(join(root, ".git/index"), Buffer.from("not-a-valid-git-index"));
    const result = await checkViteConfigPolicy({ root, loadConfig: async () => cleanConfig() });
    hasProblem(result.problems, "failed to list repository files with git");
    assert.ok(
      !result.problems.some((problem) => problem.includes("ignored/.eslintrc.json")),
      "must not fall back to walkDirectory and bypass .gitignore"
    );
  });

  it("validates boundaries alone, shadcn + boundaries combined, and rejects overrides after boundaries", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const shadcn = { ui: ["src/components/ui/*.tsx"], elements: ["button"] };
    const boundaries = {
      root,
      manifestPath: "boundaries.ts",
      packages: {
        app: {
          folder: ".",
          external: [],
          dependsOn: [],
          contexts: {
            orders: { kind: "business", dependsOn: [] }
          }
        }
      },
      layers: {
        domain: {
          path: "domain",
          imports: ["domain"],
          external: false,
          workspace: "none",
          upstream: "type",
          nodeBuiltins: false
        }
      },
      kinds: { business: ["domain"] }
    };

    const aloneCfg = { fmt: structuredClone(fmt), lint: defineLint({ boundaries }) };
    const aloneResult = await checkViteConfigPolicy({
      root,
      configs: { "vite.config.ts": { fmt: true, lint: { boundaries } } },
      loadConfig: async () => aloneCfg
    });
    assert.deepEqual(aloneResult.problems, []);

    const comboCfg = { fmt: structuredClone(fmt), lint: defineLint({ shadcn, boundaries }) };
    const comboResult = await checkViteConfigPolicy({
      root,
      configs: { "vite.config.ts": { fmt: true, lint: { shadcn, boundaries } } },
      loadConfig: async () => comboCfg
    });
    assert.deepEqual(comboResult.problems, []);

    const afterCfg = structuredClone(aloneCfg);
    afterCfg.lint.overrides.push({
      files: ["src/orders/domain/x.ts"],
      rules: { "import/no-nodejs-modules": "off" }
    });
    const afterResult = await checkViteConfigPolicy({
      root,
      configs: { "vite.config.ts": { fmt: true, lint: { boundaries } } },
      loadConfig: async () => afterCfg
    });
    hasProblem(afterResult.problems, "must match generated boundary overrides at the tail");

    const extraSettingCfg = {
      fmt: structuredClone(fmt),
      lint: defineLint({
        boundaries,
        settings: { "boundaries/ignore": ["**/*.ts"], "boundaries/include": [] }
      })
    };
    const extraSettingResult = await checkViteConfigPolicy({
      root,
      configs: { "vite.config.ts": { fmt: true, lint: { boundaries } } },
      loadConfig: async () => extraSettingCfg
    });
    hasProblem(extraSettingResult.problems, 'lint.settings["boundaries/ignore"] is not allowed');
    hasProblem(extraSettingResult.problems, 'lint.settings["boundaries/include"] is not allowed');

    const missingPluginAndSettingCfg = structuredClone(aloneCfg);
    missingPluginAndSettingCfg.lint.jsPlugins = missingPluginAndSettingCfg.lint.jsPlugins.filter(
      (plugin) => !(typeof plugin === "object" && plugin.name === "boundaries")
    );
    missingPluginAndSettingCfg.lint.settings["boundaries/legacy-templates"] = true;
    const missingPluginAndSettingResult = await checkViteConfigPolicy({
      root,
      configs: { "vite.config.ts": { fmt: true, lint: { boundaries } } },
      loadConfig: async () => missingPluginAndSettingCfg
    });
    hasProblem(missingPluginAndSettingResult.problems, "lint.jsPlugins is missing boundary plugin");
    hasProblem(
      missingPluginAndSettingResult.problems,
      'lint.settings["boundaries/legacy-templates"] must match generated boundary settings'
    );
  });

  it("rejects test directory/glob exclusions in lint.ignorePatterns and lint.exclude while allowing fixtures, snapshots, non-code and negated patterns", async () => {
    const root = makeRepo({ "vite.config.ts": "" });
    const badPatterns = [
      "test",
      "test/",
      "test/**",
      "tests/**",
      "__tests__/**",
      "**/test/**",
      "packages/*/test/**",
      "apps/td/tests/**",
      "packages/core/src/__tests__/**",
      "test/**/*.ts",
      "test/**.ts",
      "tests/**/*.{ts,tsx}",
      "test/**/*.*",
      "{test,tests,__tests__}/**",
      "**.test.ts",
      "**/*.test.ts",
      "**/*.test.*",
      "**/*.{test,spec}.{ts,tsx}",
      "*.spec.ts"
    ];
    const check = (lintCfg) =>
      checkViteConfigPolicy({ root, loadConfig: async () => ({ fmt: structuredClone(fmt), lint: lintCfg }) });
    const badIgnore = await check(defineLint({ ignorePatterns: badPatterns }));
    for (const pattern of badPatterns) {
      hasProblem(badIgnore.problems, `lint.ignorePatterns must not exclude test files or directories (${JSON.stringify(pattern)})`);
    }
    const badExcludes = ["test/**", "apps/td/tests/**", "**/__tests__/**"];
    const badExclude = await check({ ...defineLint(), exclude: badExcludes });
    for (const pattern of badExcludes) {
      hasProblem(badExclude.problems, `lint.exclude must not exclude test files or directories (${JSON.stringify(pattern)})`);
    }
    const good = await check(
      defineLint({
        ignorePatterns: [
          "dist/**",
          "test/fixtures/**",
          "packages/app/test/fixtures/**",
          "**/__tests__/fixtures/**",
          "test/__snapshots__/**",
          "test/fixtures/broken.test.ts",
          "test/fixtures/**/*.test.ts",
          "test/fixtures/app/test/**",
          "test/**/*.snap",
          "tests/**/*.md",
          "!test/**"
        ]
      })
    );
    assert.deepEqual(good.problems, []);
  });
});
