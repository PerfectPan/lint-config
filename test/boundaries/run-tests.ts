import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  allowed,
  boundaryLint,
  checkManifest,
  createCaseRunner,
  missingBoundaryRules,
  type BoundaryManifest
} from "@perfectpan/lint-config/boundaries";
import { defineLint } from "@perfectpan/lint-config/vite-plus";

import { testAdoptionRegressions } from "./suites/adoption-regressions.ts";
import { testLayoutAndAlias } from "./suites/layout-and-alias.ts";
import { manifest } from "../fixtures/boundaries/manifest.ts";
import { testModelExtensions } from "./suites/model-extensions.ts";
import { testReviewRegressions } from "./suites/review-regressions.ts";
import { testTestBoundaries } from "./suites/test-boundaries.ts";
import { testWildcardAndWorkspaceRegressions } from "./suites/wildcard-and-workspace-regressions.ts";
import { dependencyCases } from "./suites/dependency-cases.ts";
import { ruleCases } from "./suites/rule-cases.ts";
import viteConfig from "../fixtures/boundaries/vite.config.ts";

const cases = [...dependencyCases, ...ruleCases];

function testMissingBoundaryRules(): void {
  assert.deepEqual(missingBoundaryRules(viteConfig.lint, manifest), []);
  assert.deepEqual(
    missingBoundaryRules(
      {
        ...viteConfig.lint,
        overrides: [
          ...(viteConfig.lint?.overrides ?? []),
          { files: ["packages/app/src/**/*.ts"], rules: { "import/no-nodejs-modules": "off" } }
        ]
      },
      manifest
    ),
    ["overrides"]
  );
  assert.deepEqual(missingBoundaryRules({ ...viteConfig.lint, jsPlugins: [] }, manifest), ["jsPlugins"]);
  assert.deepEqual(missingBoundaryRules({ ...viteConfig.lint, settings: {} }, manifest), ["settings"]);
  assert.deepEqual(
    missingBoundaryRules(
      {
        ...viteConfig.lint,
        settings: { ...viteConfig.lint?.settings, "import/extensions": [".ts"] }
      },
      manifest
    ),
    []
  );
  assert.deepEqual(
    missingBoundaryRules(
      {
        ...viteConfig.lint,
        settings: { ...viteConfig.lint?.settings, "boundaries/ignore": ["**/*.ts"] }
      },
      manifest
    ),
    ["settings"]
  );

  // Nested pinned subpath blocks the exact parent subpath (`^@pkg/a$`) when only `@pkg/a/b` is allowed,
  // and brace globs expand into distinct regions without losing probe matching.
  const nestedPinManifest: BoundaryManifest = {
    ...manifest,
    packages: {
      ...manifest.packages,
      "@fixture/kit": {
        ...manifest.packages["@fixture/kit"]!,
        exports: { ".": "value", a: "value", "a/b": "value" }
      }
    },
    pinned: {
      "@fixture/kit": ["packages/app/src/bootstrap/**"],
      "@fixture/kit/a/b": ["packages/app/src/orders/infra/{one,two}.ts"]
    }
  };
  const nestedGenerated = boundaryLint(nestedPinManifest);
  const oneRegion = nestedGenerated.overrides.find((ov) => ov.files.includes("packages/app/src/orders/infra/one.ts"));
  assert.ok(oneRegion !== undefined, "brace glob should expand to exact region for one.ts");
  const restrictedRule = oneRegion.rules?.["no-restricted-imports"] as
    | ["error", { patterns: Array<{ regex: string }> }]
    | undefined;
  assert.ok(
    restrictedRule?.[1].patterns.some((p) => p.regex === "^@fixture/kit/(a)$"),
    "allowing @fixture/kit/a/b must still block exact ^@fixture/kit/(a)$"
  );

  // Cross-package single-star globs specialize onto active scopes without dropping nodeBuiltins or swallowing `/**`.
  const crossPkgManifest: BoundaryManifest = {
    ...manifest,
    dynamicImportExcept: ["packages/app/src/orders/domain/order/**"],
    syntax: [
      ...(manifest.syntax ?? []),
      {
        tag: "cross-pkg-test",
        message: "test rule",
        selectors: ["DebuggerStatement"],
        in: {
          layers: ["application"],
          except: ["packages/*/src/orders/application/exempt-star/**", "packages/app/src/orders/*/exempt-sub/**"]
        }
      }
    ]
  };
  const crossPkgGenerated = boundaryLint(crossPkgManifest);
  const crossPkgRegions = crossPkgGenerated.overrides.flatMap((ov) => ov.files);
  assert.ok(
    crossPkgRegions.includes("packages/app/src/orders/application/exempt-star/**"),
    "cross-package single-star glob should specialize onto active application scope"
  );
  assert.equal(
    crossPkgRegions.includes("packages/*/src/orders/application/exempt-star/**"),
    false,
    "unspecialized cross-package wildcard glob should not remain as a scope-less region"
  );
  assert.equal(
    crossPkgRegions.includes("packages/app/src/orders/domain/exempt-sub/adapters"),
    false,
    "trailing /** must not be swallowed into a directory segment"
  );
  assert.ok(
    crossPkgRegions.includes("packages/app/src/orders/domain/order/adapters/**"),
    "parent glob ending in /** should specialize into nested wildcard child scope"
  );
  const exemptStarOverride = crossPkgGenerated.overrides.find((ov) =>
    ov.files.includes("packages/app/src/orders/application/exempt-star/**")
  );
  assert.ok(exemptStarOverride !== undefined);
  assert.ok(exemptStarOverride.rules !== undefined);
  assert.equal(exemptStarOverride.rules["import/no-nodejs-modules"], "error");
  const exemptStarSyntax = exemptStarOverride.rules["eslint-js/no-restricted-syntax"] as readonly unknown[] | undefined;
  assert.equal(
    exemptStarSyntax
      ?.slice(1)
      .some((entry) => (entry as { message?: string }).message?.includes("[cross-pkg-test]") === true),
    false,
    "exempt-star override should drop [cross-pkg-test]"
  );
  assert.ok(
    crossPkgRegions.includes("packages/app/src/orders/application/exempt-sub/**"),
    "orders/*/exempt-sub/** should specialize onto orders/application/exempt-sub/**"
  );

  const withoutBoundaries = defineLint({ boundaries: false });
  assert.equal("settings" in withoutBoundaries, false);
  assert.equal(withoutBoundaries.jsPlugins?.length, 1);
  console.log("ok    boundaries: missingBoundaryRules and defineLint({ boundaries: false })");
}

function testCheckManifest(): void {
  assert.deepEqual(checkManifest(manifest), { problems: [] });

  const broken = structuredClone(manifest) as BoundaryManifest;
  const cycleManifest: BoundaryManifest = {
    ...broken,
    packages: {
      ...broken.packages,
      "@fixture/kit": {
        ...broken.packages["@fixture/kit"]!,
        dependsOn: [{ package: "@fixture/app" }]
      },
      "@fixture/app": {
        ...broken.packages["@fixture/app"]!,
        contexts: {
          ...broken.packages["@fixture/app"]!.contexts,
          orders: { kind: "business", dependsOn: ["billing"] },
          billing: { kind: "business", dependsOn: ["orders"] }
        }
      }
    }
  };
  const cycleProblems = checkManifest(cycleManifest).problems;
  assert.ok(
    cycleProblems.some((p) => p.includes("package dependency cycle")),
    `missing package cycle: ${cycleProblems.join(", ")}`
  );
  assert.ok(
    cycleProblems.some((p) => p.includes("context dependency cycle")),
    `missing context cycle: ${cycleProblems.join(", ")}`
  );

  const tmpRoot = mkdtempSync(join(tmpdir(), "boundaries-manifest-check-"));
  try {
    mkdirSync(join(tmpRoot, "src/domain/order"), { recursive: true });
    mkdirSync(join(tmpRoot, "src/rogue"), { recursive: true });
    mkdirSync(join(tmpRoot, "src/tech/domain"), { recursive: true });
    writeFileSync(join(tmpRoot, "package.json"), JSON.stringify({ name: "solo", dependencies: { extra: "1.0.0" } }));
    writeFileSync(join(tmpRoot, "src/domain/order/order.ts"), "export const x = 1;\n");
    writeFileSync(join(tmpRoot, "src/rogue/file.ts"), "export const y = 2;\n");
    writeFileSync(join(tmpRoot, "src/tech/public.ts"), "export const z = 3;\n");
    writeFileSync(join(tmpRoot, "src/tech/domain/bad.ts"), "export const bad = 4;\n");
    const soloManifest: BoundaryManifest = {
      root: tmpRoot,
      manifestPath: "boundaries.ts",
      packages: {
        solo: {
          folder: ".",
          external: ["missing-pkg"],
          dependsOn: [{ package: "ghost" }],
          entries: [{ file: "src/missing.ts" }],
          contexts: {
            core: { kind: "missing-kind", dependsOn: ["nope"] },
            tech: { kind: "technical", dependsOn: [] },
            overlap: { kind: "technical", directory: "tech/sub", dependsOn: [] }
          },
          areas: {
            a: {
              path: "src/a",
              imports: ["no-area", "context:no-ctx"],
              external: false,
              workspace: "none",
              nodeBuiltins: false
            }
          }
        }
      },
      layers: {
        domain: {
          path: "domain",
          imports: ["domain"],
          external: false,
          workspace: "none",
          hidden: ["ghost-hidden"],
          upstream: "type",
          nodeBuiltins: false
        }
      },
      kinds: {
        technical: ["missing-layer"]
      }
    };
    const problems = checkManifest(soloManifest).problems;
    for (const needle of [
      'unknown layer "missing-layer"',
      'hidden references unknown package "ghost-hidden"',
      "dependency extra is not covered by external",
      "external references missing-pkg",
      'dependsOn references unknown package "ghost"',
      "declared entry file does not exist: src/missing.ts",
      'unknown context kind "missing-kind"',
      "missing public.ts (src/core/public.ts)",
      "overlaps with",
      'imports unknown area "no-area"',
      'imports unknown context "no-ctx"',
      "uncovered source file src/rogue/file.ts",
      'disallowed by kind "technical"'
    ]) {
      assert.ok(
        problems.some((p) => p.includes(needle)),
        `expected problem containing "${needle}", got:\n${problems.join("\n")}`
      );
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  // Test-only workspace devDependencies stay outside dependsOn, and npm/yarn workspaces (non-"workspace:" ranges)
  // are recognized by manifest package name.
  const devOnlyRoot = mkdtempSync(join(tmpdir(), "boundaries-devonly-check-"));
  try {
    mkdirSync(join(devOnlyRoot, "packages/core/src"), { recursive: true });
    mkdirSync(join(devOnlyRoot, "packages/test-util/src"), { recursive: true });
    writeFileSync(join(devOnlyRoot, "package.json"), JSON.stringify({ name: "ws", workspaces: ["packages/*"] }));
    writeFileSync(
      join(devOnlyRoot, "packages/core/package.json"),
      JSON.stringify({
        name: "@ws/core",
        dependencies: {},
        devDependencies: { "@ws/test-util": "*" }
      })
    );
    writeFileSync(join(devOnlyRoot, "packages/test-util/package.json"), JSON.stringify({ name: "@ws/test-util" }));
    writeFileSync(join(devOnlyRoot, "packages/core/src/index.ts"), "export const core = 1;\n");
    writeFileSync(join(devOnlyRoot, "packages/test-util/src/index.ts"), "export const util = 1;\n");
    const devOnlyManifest: BoundaryManifest = {
      root: devOnlyRoot,
      manifestPath: "boundaries.ts",
      packages: {
        "@ws/core": {
          folder: "packages/core",
          external: [],
          dependsOn: [],
          contexts: {},
          areas: {
            src: { path: "src", imports: ["src"], external: false, workspace: "none", nodeBuiltins: false }
          }
        },
        "@ws/test-util": {
          folder: "packages/test-util",
          external: [],
          dependsOn: [],
          contexts: {},
          areas: {
            src: { path: "src", imports: ["src"], external: false, workspace: "none", nodeBuiltins: false }
          }
        }
      },
      layers: {},
      kinds: {}
    };
    assert.deepEqual(checkManifest(devOnlyManifest), { problems: [] });
  } finally {
    rmSync(devOnlyRoot, { recursive: true, force: true });
  }
  console.log("ok    boundaries: checkManifest passes clean fixture and catches each error class");
}

async function testRunnerErrorPaths(): Promise<void> {
  const broken = createCaseRunner({
    root: manifest.root,
    prepare(copy) {
      const cfg = join(copy, "vite.config.ts");
      writeFileSync(cfg, 'throw new Error("broken boundary config");\n');
    }
  });
  try {
    await assert.rejects(
      () => broken.run([allowed("probe", "packages/kit", "src/index.ts", "")]),
      /did not return a valid JSON report/
    );
  } finally {
    broken.close();
  }

  const missingConfig = createCaseRunner({
    root: manifest.root,
    prepare(copy) {
      rmSync(join(copy, "vite.config.ts"));
    }
  });
  try {
    await assert.rejects(
      () => missingConfig.run([allowed("probe", "packages/kit", "src/index.ts", "")]),
      /Cannot wrap missing config file: vite\.config\.ts/
    );
  } finally {
    missingConfig.close();
  }

  const originalPkg = readFileSync(join(manifest.root, "package.json"), "utf8");
  assert.ok(originalPkg.includes("eslint-plugin-boundaries"));
  console.log("ok    boundaries: createCaseRunner reports broken/missing config failures explicitly");
}

async function main(): Promise<void> {
  testMissingBoundaryRules();
  testReviewRegressions();
  testCheckManifest();

  const runner = createCaseRunner({ root: manifest.root });
  try {
    const results = await runner.run(cases);
    const failed = results.filter((result) => !result.passed);
    if (failed.length > 0) {
      for (const result of failed) {
        const detail = result.diagnostics.map((d) => `    ${d.code ?? ""}: ${d.message} ${d.help ?? ""}`).join("\n");
        console.error(
          `FAIL  ${result.case.name} (expected [${result.case.expected.join(", ")}], got [${result.reported.join(", ")}])\n${detail}`
        );
      }
      process.exitCode = 1;
      return;
    }
    console.log(`ok    boundaries: all ${results.length} lint cases passed via createCaseRunner`);
  } finally {
    runner.close();
  }

  await testModelExtensions(manifest.root);
  await testAdoptionRegressions(manifest.root);
  await testWildcardAndWorkspaceRegressions();
  await testLayoutAndAlias(manifest.root, manifest);
  await testTestBoundaries(manifest.root, manifest);
  await testRunnerErrorPaths();
}

await main();
