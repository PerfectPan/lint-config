import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  allowed,
  boundaryLint,
  checkManifest,
  createCaseRunner,
  fresh,
  missingBoundaryRules,
  rejects,
  type BoundaryManifest,
  type Case,
  type CaseRunnerOptions
} from "@perfectpan/lint-config/boundaries";
import { defineLint } from "@perfectpan/lint-config/vite-plus";

function writeFiles(base: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(base, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

async function runFixtureCases(options: CaseRunnerOptions, cases: readonly Case[], label: string): Promise<void> {
  const runner = createCaseRunner(options);
  try {
    const results = await runner.run(cases);
    const failed = results.filter((r) => !r.passed);
    assert.equal(
      failed.length,
      0,
      `${label} failed:\n${failed
        .map(
          (r) =>
            `  ${r.case.name}: expected [${r.case.expected.join(", ")}], got [${r.reported.join(", ")}]\n` +
            r.diagnostics.map((d) => `    ${d.code ?? ""}: ${d.message}`).join("\n")
        )
        .join("\n")}`
    );
  } finally {
    runner.close();
  }
}

async function testDefaultBackwardCompatibility(fixtureRoot: string, baseManifest: BoundaryManifest): Promise<void> {
  const defaultGenerated = boundaryLint(baseManifest);
  assert.deepEqual(boundaryLint({ ...baseManifest, testBoundaries: false }), defaultGenerated);
  const elements = defaultGenerated.settings["boundaries/elements"] as Array<{ type?: string }>;
  assert.equal(elements.some((el) => typeof el.type === "string" && el.type.startsWith("__test__:")), false);

  await runFixtureCases(
    { root: fixtureRoot },
    [
      allowed(
        "default off: colocated test keeps sibling context access",
        "packages/app",
        "src/orders/domain/order/order.test.ts",
        'export { invoiceTag } from "../../../billing/domain/invoice/invoice.js";'
      ),
      allowed(
        "default off: package test dir is not enforced",
        "packages/app",
        "test/default-off.test.ts",
        'export { orderTag } from "../src/orders/domain/order/order.js";'
      )
    ],
    "default off"
  );
}

async function testMonorepoTestBoundaries(fixtureRoot: string): Promise<void> {
  await runFixtureCases(
    {
      root: fixtureRoot,
      prepare(copy) {
        writeFiles(copy, {
          "vite.config.ts":
            'import { defineLint, fmt } from "@perfectpan/lint-config/vite-plus";\n' +
            'import { defineConfig } from "vite-plus";\n' +
            'import { manifest } from "./manifest.ts";\n' +
            "export default defineConfig({ fmt, lint: defineLint({ boundaries: { ...manifest, testBoundaries: true } }) });\n",
          "packages/app/test/helper.ts": "export const appHelper = 1;\n",
          "test/helper.ts": "export const rootHelper = 1;\n"
        });
      }
    },
    [
      allowed(
        "colocated test keeps intra-context, IO, external, syntax, sibling facade, and declared export access",
        "packages/app",
        "src/orders/domain/order/order.test.ts",
        'import { readFileSync } from "node:fs";\nimport { sdkClient } from "fake-sdk";\nimport { repoTag } from "../../infra/repo.js";\nimport { sharedHelper } from "../../../lib/helper.js";\nimport { billingValue } from "../../../billing/public.js";\nimport { kitUtil } from "@fixture/kit/util";\nexport const check = () => [readFileSync, sdkClient, repoTag, sharedHelper, billingValue, kitUtil, new Date(), process.env];'
      ),
      allowed(
        "context __tests__/ helper keeps intra-context and IO exemptions",
        "packages/app",
        "src/orders/__tests__/fake-repo.ts",
        'import { readFileSync } from "node:fs";\nimport { orderTag } from "../domain/order/order.js";\nexport const fake = () => [readFileSync, orderTag, new Date()];'
      ),
      rejects(
        "colocated test cannot value-import sibling context internal",
        "packages/app",
        "src/orders/domain/order/order.test.ts",
        'export { invoiceTag } from "../../../billing/domain/invoice/invoice.js";',
        "test-boundary"
      ),
      rejects(
        "colocated test cannot type-import sibling context internal",
        "packages/app",
        "src/orders/domain/order/order.test.ts",
        'import type { invoiceTag } from "../../../billing/domain/invoice/invoice.js";\nexport type T = typeof invoiceTag;',
        "test-boundary"
      ),
      rejects(
        "context __tests__/ cannot bypass sibling context facade",
        "packages/app",
        "src/orders/__tests__/bad-sibling.ts",
        'export { chargeTag } from "../../billing/application/charge.js";',
        "test-boundary"
      ),
      rejects(
        "non-context area test cannot bypass context facade",
        "packages/app",
        "src/bootstrap/wire.test.ts",
        'export { orderTag } from "../orders/domain/order/order.js";',
        "test-boundary"
      ),
      rejects(
        "colocated test cannot deep-import or relative-escape another package",
        "packages/app",
        "src/orders/domain/order/order.test.ts",
        'export { kitValue } from "@fixture/kit/internal/core.js";\nexport { kitUtil } from "../../../../../kit/src/index.js";',
        ["deep-import", "relative-escape"]
      ),
      allowed(
        "package test/ imports facades, areas, own helper, node built-in, and declared exports",
        "packages/app",
        "test/integration.test.ts",
        'import { readFileSync } from "node:fs";\nimport { appHelper } from "./helper.js";\nimport { placeOrder } from "../src/orders/public.js";\nimport { wireTag } from "../src/bootstrap/wire.js";\nimport { kitUtil } from "@fixture/kit/util";\nexport const run = () => [readFileSync, appHelper, placeOrder, wireTag, kitUtil, new Date()];'
      ),
      rejects(
        "package test/ cannot bypass context facade",
        "packages/app",
        "test/bad-facade.test.ts",
        'export { orderTag } from "../src/orders/domain/order/order.js";',
        "test-boundary"
      ),
      rejects(
        "package tests/ cannot bypass nested context facade",
        "packages/app",
        "tests/bad-nested.test.ts",
        'export { clientTag } from "../src/integrations/feed/infra/client.js";',
        "test-boundary"
      ),
      rejects(
        "package __tests__/ cannot bypass context facade",
        "packages/app",
        "__tests__/bad-dunder.test.ts",
        'export { invoiceTag } from "../src/billing/domain/invoice/invoice.js";',
        "test-boundary"
      ),
      rejects(
        "package test/ cannot deep-import or relative-escape another package",
        "packages/app",
        "test/bad-cross-pkg.test.ts",
        'export { kitValue } from "@fixture/kit/internal/core.js";\nexport { kitUtil } from "../../kit/src/index.js";',
        ["deep-import", "relative-escape"]
      ),
      allowed(
        "monorepo root test/ imports declared exports, node built-in, and own helper",
        ".",
        "test/e2e.test.ts",
        'import { readFileSync } from "node:fs";\nimport { rootHelper } from "./helper.js";\nimport { kitUtil } from "@fixture/kit/util";\nexport const run = () => [readFileSync, rootHelper, kitUtil, new Date()];'
      ),
      rejects(
        "monorepo root test/ cannot deep-import package internals",
        ".",
        "test/bad-root-deep.test.ts",
        'export { kitValue } from "@fixture/kit/internal/core.js";',
        "deep-import"
      ),
      rejects(
        "monorepo root tests/ cannot relative-import workspace package source",
        ".",
        "tests/bad-root-escape.test.ts",
        'export { orderTag } from "../packages/app/src/orders/domain/order/order.js";',
        "relative-escape"
      ),
      rejects(
        "JS/MJS test files are covered by testBoundaries too",
        "packages/app",
        "test/bypass.test.mjs",
        'export { orderTag } from "../src/orders/domain/order/order.js";',
        "test-boundary"
      ),
      rejects(
        "production source still cannot import package test helper",
        "packages/app",
        fresh("src/orders/infra/prod-no-test.ts"),
        'export { appHelper } from "../../../test/helper.js";',
        "relative-escape"
      )
    ],
    "monorepo testBoundaries"
  );
}

async function testPerPackageAndCustomOptions(fixtureRoot: string): Promise<void> {
  await runFixtureCases(
    {
      root: fixtureRoot,
      perPackage: true,
      prepare(copy) {
        writeFiles(copy, {
          "packages/app/vite.config.ts":
            'import { defineLint } from "@perfectpan/lint-config/vite-plus";\n' +
            'import { manifest } from "../../manifest.ts";\n' +
            'export default { lint: defineLint({ boundaries: { manifest: { ...manifest, testBoundaries: { testDirs: ["specs"], exclude: ["packages/app/specs/fixtures/**"] } }, package: "@fixture/app" } }) };\n'
        });
      }
    },
    [
      allowed(
        "per-package custom testDirs allows context facade",
        "packages/app",
        "specs/flow.test.ts",
        'export { placeOrder } from "../src/orders/public.js";'
      ),
      rejects(
        "per-package custom testDirs rejects context internal and cross-package deep import",
        "packages/app",
        "specs/bad-flow.test.ts",
        'export { orderTag } from "../src/orders/domain/order/order.js";\nexport { kitValue } from "@fixture/kit/internal/core.js";',
        ["test-boundary", "deep-import"]
      ),
      allowed(
        "per-package testBoundaries.exclude skips fixture subtree",
        "packages/app",
        "specs/fixtures/bad.test.ts",
        'export { orderTag } from "../../src/orders/domain/order/order.js";'
      )
    ],
    "per-package testBoundaries"
  );
}

async function testSinglePackageIndexFacade(fixtureRoot: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "test-boundaries-solo-"));
  try {
    symlinkSync(join(fixtureRoot, "node_modules"), join(dir, "node_modules"));
    const soloBody = {
      manifestPath: "manifest.ts",
      testBoundaries: true,
      packages: {
        "@solo/app": {
          folder: ".",
          external: [],
          dependsOn: [],
          forbidInternalIndex: true,
          contexts: {
            orders: { kind: "business", entry: "index.ts", forbidInternalIndex: true, dependsOn: ["billing"] },
            billing: { kind: "business", entry: "index.ts", forbidInternalIndex: true, dependsOn: [] }
          },
          areas: {
            kernel: { path: "src/kernel", imports: ["kernel"], external: false, workspace: "none", nodeBuiltins: false }
          }
        }
      },
      layers: {
        domain: {
          path: "domain",
          imports: ["domain", "area:kernel"],
          external: false,
          workspace: "none",
          upstream: "type",
          nodeBuiltins: false,
          layout: { allow: ["order.ts", "invoice.ts"] }
        },
        infra: {
          path: "infra",
          imports: ["domain", "infra", "area:kernel"],
          external: false,
          workspace: "none",
          upstream: "value",
          nodeBuiltins: true
        }
      },
      kinds: { business: ["domain", "infra"] }
    } as const;

    writeFiles(dir, {
      "package.json": JSON.stringify({ name: "@solo/app", private: true, type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true }
      }),
      "src/kernel/util.ts": "export const kernelUtil = 1;\n",
      "src/orders/domain/order.ts": "export const orderValue = 1;\n",
      "src/orders/infra/repo.ts": "export const repoValue = 1;\n",
      "src/orders/index.ts": 'export { orderValue } from "./domain/order.js";\n',
      "src/billing/domain/invoice.ts": "export const invoiceValue = 1;\n",
      "src/billing/index.ts": 'export { invoiceValue } from "./domain/invoice.js";\n',
      "src/orders/__tests__/helper.ts": 'export { orderValue } from "../domain/order.js";\n',
      "src/orders/__tests__/index.ts": 'export { orderValue } from "./helper.js";\n',
      "manifest.ts":
        'import { realpathSync } from "node:fs";\nimport { fileURLToPath } from "node:url";\n' +
        `export const manifest = { root: realpathSync.native(fileURLToPath(new URL(".", import.meta.url))), ...${JSON.stringify(soloBody)} };\n`,
      "vite.config.ts":
        'import { defineLint } from "@perfectpan/lint-config/vite-plus";\nimport { manifest } from "./manifest.ts";\nexport default { lint: defineLint({ boundaries: manifest }) };\n'
    });

    const soloManifest: BoundaryManifest = { root: realpathSync.native(dir), ...soloBody };
    assert.deepEqual(checkManifest(soloManifest).problems, []);
    const badProblems = checkManifest({
      ...soloManifest,
      testBoundaries: { testDirs: ["../escape", "src/nested", "test-*"], exclude: ["./"] }
    }).problems;
    for (const expected of ['invalid test directory "../escape"', 'invalid test directory "src/nested"', 'invalid test directory "test-*"', "testBoundaries.exclude"]) {
      assert.ok(badProblems.some((p) => p.includes(expected)), `missing "${expected}" in ${badProblems.join("\n")}`);
    }
    assert.deepEqual(missingBoundaryRules(defineLint({ boundaries: soloManifest }), soloManifest), []);

    // A package whose folder matches a testDir (e.g. packages/test) must keep src/ production files covered.
    writeFiles(dir, {
      "packages/test/package.json": JSON.stringify({ name: "@solo/test-utils", private: true }),
      "packages/test/src/uncovered.ts": "export const x = 1;\n"
    });
    const testNamedPkgManifest: BoundaryManifest = {
      ...soloManifest,
      packages: { "@solo/test-utils": { folder: "packages/test", external: [], dependsOn: [], contexts: {} } }
    };
    const pkgTestExcludes = boundaryLint(testNamedPkgManifest).overrides[0]?.excludeFiles ?? [];
    assert.equal(pkgTestExcludes.includes("**/test/**"), false);
    assert.equal(pkgTestExcludes.includes("packages/test/src/**/test/**"), true);
    assert.ok(checkManifest(testNamedPkgManifest).problems.some((p) => p.includes("packages/test/src/uncovered.ts")));

    await runFixtureCases(
      { root: dir },
      [
        allowed(
          "single-package test/ imports index.ts facade and kernel area",
          ".",
          "test/flow.test.ts",
          'export { orderValue } from "../src/orders/index.js";\nexport { kernelUtil } from "../src/kernel/util.js";'
        ),
        rejects(
          "single-package test/ rejects bypassing index.ts facade",
          ".",
          "test/bad-flow.test.ts",
          'export { orderValue } from "../src/orders/domain/order.js";',
          "test-boundary"
        ),
        allowed(
          "single-package colocated test keeps intra-context access and imports sibling index.ts",
          ".",
          "src/orders/domain/order.test.ts",
          'export { repoValue } from "../infra/repo.js";\nexport { invoiceValue } from "../../billing/index.js";'
        ),
        rejects(
          "single-package colocated test rejects sibling context internal",
          ".",
          "src/orders/domain/order.test.ts",
          'export { invoiceValue } from "../../billing/domain/invoice.js";',
          "test-boundary"
        )
      ],
      "single-package index.ts testBoundaries"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function testTestBoundaries(fixtureRoot: string, baseManifest: BoundaryManifest): Promise<void> {
  await testDefaultBackwardCompatibility(fixtureRoot, baseManifest);
  await testMonorepoTestBoundaries(fixtureRoot);
  await testPerPackageAndCustomOptions(fixtureRoot);
  await testSinglePackageIndexFacade(fixtureRoot);
  console.log("ok    boundaries: opt-in testBoundaries cases passed via createCaseRunner");
}
