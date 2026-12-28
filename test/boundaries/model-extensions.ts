import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  allowed,
  boundaryLint,
  checkManifest,
  createCaseRunner,
  missingBoundaryRules,
  rejects
} from "@perfectpan/lint-config/boundaries";

const EXT_MANIFEST_SOURCE = `
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
export const manifest = {
  root: realpathSync.native(fileURLToPath(new URL(".", import.meta.url))),
  manifestPath: "manifest.ts",
  dynamicImportExcept: ["packages/app/src/orders/infra/loader.ts"],
  packages: {
    "@ext/utils": {
      folder: "packages/utils",
      external: [],
      dependsOn: [],
      exports: { result: "value", json: "value" },
      contexts: {},
      areas: { src: { path: "src", imports: ["src"], external: false, workspace: "none", nodeBuiltins: false } }
    },
    "@ext/shell": {
      folder: "packages/shell",
      external: [],
      dependsOn: [],
      exports: { catalog: "value", platform: "value" },
      contexts: {},
      areas: { src: { path: "src", imports: ["src"], external: false, workspace: "none", nodeBuiltins: false } }
    },
    "@ext/app": {
      folder: "packages/app",
      external: [],
      dependsOn: [{ package: "@ext/utils" }, { package: "@ext/shell" }],
      contexts: {
        kernel: { kind: "flat", entry: false, dependsOn: [] },
        orders: { kind: "business", entry: "index.ts", dependsOn: [{ context: "kernel", kind: "type" }] },
        billing: { kind: "business", entry: "index.ts", dependsOn: [] },
        ext: { kind: "extension", dependsOn: [] }
      },
      areas: {
        "shared-lib": { path: "src/lib", imports: ["shared-lib"], external: false, workspace: "none", nodeBuiltins: false }
      }
    }
  },
  layers: {
    domain: {
      path: "domain",
      imports: ["domain", "lib", "area:shared-lib"],
      external: false,
      workspace: [
        { package: "*", kind: "type" },
        { package: "@ext/utils", subpaths: ["json"], kind: "value" },
        { package: "@ext/shell", subpaths: ["catalog"], kind: "value" }
      ],
      hidden: ["@ext/shell/platform"],
      upstream: "type",
      nodeBuiltins: false
    },
    infra: {
      path: "infra",
      imports: ["domain", "infra", "lib"],
      external: false,
      workspace: "any",
      upstream: "value",
      nodeBuiltins: true
    },
    lib: {
      path: "lib",
      imports: ["lib"],
      external: false,
      workspace: "none",
      upstream: "type",
      nodeBuiltins: false,
      kindGated: false
    },
    flat: {
      path: ".",
      imports: ["flat"],
      external: false,
      workspace: "none",
      upstream: "value",
      nodeBuiltins: false
    },
    extension: {
      path: "*",
      imports: ["extension"],
      external: false,
      workspace: "none",
      upstream: "value",
      nodeBuiltins: true
    }
  },
  kinds: {
    business: ["domain", "infra", "lib"],
    flat: ["flat"],
    extension: ["extension"]
  }
};
`;

const EXT_FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "ext-ws", private: true, type: "module" }),
  "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
  "tsconfig.json": JSON.stringify({ extends: "@perfectpan/lint-config/tsconfig/node.json" }),
  "packages/utils/package.json": JSON.stringify({
    name: "@ext/utils",
    exports: { "./result": "./src/result.js", "./json": "./src/json.js" }
  }),
  "packages/utils/tsconfig.json": JSON.stringify({
    extends: "@perfectpan/lint-config/tsconfig/node.json",
    include: ["src/**/*.ts"]
  }),
  "packages/utils/src/result.ts": "export type Result = { ok: true };\nexport const okVal = 1;\n",
  "packages/utils/src/json.ts": "export const toJson = (v: unknown): string => JSON.stringify(v);\n",
  "packages/shell/package.json": JSON.stringify({
    name: "@ext/shell",
    exports: { "./catalog": "./src/catalog.js", "./platform": "./src/platform.js" }
  }),
  "packages/shell/tsconfig.json": JSON.stringify({
    extends: "@perfectpan/lint-config/tsconfig/node.json",
    include: ["src/**/*.ts"]
  }),
  "packages/shell/src/catalog.ts": "export const catalogTag = 'cat';\n",
  "packages/shell/src/platform.ts": "export type Platform = { run(): void };\nexport const platform = 1;\n",
  "packages/app/package.json": JSON.stringify({
    name: "@ext/app",
    dependencies: { "@ext/utils": "workspace:*", "@ext/shell": "workspace:*" }
  }),
  "packages/app/tsconfig.json": JSON.stringify({
    extends: "@perfectpan/lint-config/tsconfig/node.json",
    include: ["src/**/*.ts"]
  }),
  "packages/app/src/lib/helper.ts": "export const sharedVal = 1;\n",
  "packages/app/src/kernel/id.ts": "export const kernelId = 'k';\nexport type KernelId = string;\n",
  "packages/app/src/orders/index.ts": "export const ordersEntry = 'o';\n",
  "packages/app/src/orders/domain/order/order.ts": "export const orderVal = 1;\n",
  "packages/app/src/orders/infra/loader.ts": "export const loaderTag = 'l';\n",
  "packages/app/src/billing/index.ts": "export const billingEntry = 'b';\n",
  "packages/app/src/billing/domain/invoice/invoice.ts": "export const invVal = 1;\n",
  "packages/app/src/ext/public.ts": "export const extEntry = 'e';\n",
  "packages/app/src/ext/worker/lib/util.ts": "export const extLib = 1;\n",
  "manifest.ts": EXT_MANIFEST_SOURCE,
  "vite.config.ts": [
    'import { defineLint, fmt } from "@perfectpan/lint-config/vite-plus";',
    'import { manifest } from "./manifest.ts";',
    "export default { fmt, lint: defineLint({ boundaries: manifest }) };",
    ""
  ].join("\n"),
  "packages/app/vite.config.ts": [
    'import { defineLint, fmt } from "@perfectpan/lint-config/vite-plus";',
    'import { manifest } from "../../manifest.ts";',
    'export default { fmt, lint: defineLint({ boundaries: { manifest, package: "@ext/app" } }) };',
    ""
  ].join("\n")
};

const EXT_CASES = [
  allowed(
    "domain imports package-level area:shared-lib",
    "packages/app",
    "src/orders/domain/order/a.ts",
    'export { sharedVal } from "../../../lib/helper.js";'
  ),
  allowed(
    "domain imports value from @ext/utils/json grant",
    "packages/app",
    "src/orders/domain/order/b.ts",
    'export { toJson } from "@ext/utils/json";'
  ),
  allowed(
    "domain imports type from @ext/utils/result wildcard grant",
    "packages/app",
    "src/orders/domain/order/c.ts",
    'import type { Result } from "@ext/utils/result"; export type R = Result;'
  ),
  rejects(
    "domain rejects value from @ext/utils/result",
    "packages/app",
    "src/orders/domain/order/d.ts",
    'export { okVal } from "@ext/utils/result";',
    "types-only"
  ),
  allowed(
    "domain imports value from @ext/shell/catalog grant",
    "packages/app",
    "src/orders/domain/order/e.ts",
    'export { catalogTag } from "@ext/shell/catalog";'
  ),
  rejects(
    "domain rejects hidden subpath @ext/shell/platform even as type",
    "packages/app",
    "src/orders/domain/order/f.ts",
    'import type { Platform } from "@ext/shell/platform"; export type P = Platform;',
    "layer"
  ),
  allowed(
    "domain imports type from entry:false kernel context",
    "packages/app",
    "src/orders/domain/order/g.ts",
    'import type { KernelId } from "../../../kernel/id.js"; export type K = KernelId;'
  ),
  rejects(
    "domain rejects value from entry:false kernel context",
    "packages/app",
    "src/orders/domain/order/h.ts",
    'export { kernelId } from "../../../kernel/id.js";',
    "types-only"
  ),
  rejects(
    "billing rejects undeclared entry:false kernel context",
    "packages/app",
    "src/billing/domain/invoice/a.ts",
    'export { kernelId } from "../../../kernel/id.js";',
    "context-dependency"
  ),
  rejects(
    "orders rejects undeclared billing custom index.ts facade",
    "packages/app",
    "src/orders/infra/a.ts",
    'export { billingEntry } from "../../billing/index.js";',
    "context-dependency"
  ),
  allowed(
    "dynamicImportExcept exempts declared loader file",
    "packages/app",
    "src/orders/infra/loader.ts",
    "export const load = (p: string): Promise<unknown> => import(p);"
  ),
  rejects(
    "dynamic import still rejected outside dynamicImportExcept",
    "packages/app",
    "src/orders/infra/b.ts",
    "export const load = (p: string): Promise<unknown> => import(p);",
    "dynamic-import"
  ),
  allowed(
    "kindGated: false allows lib/ directory inside extension context",
    "packages/app",
    "src/ext/worker/lib/util.ts",
    "export const more = 2;"
  )
];

function writeFixtureFiles(root: string): void {
  for (const [relPath, content] of Object.entries(EXT_FILES)) {
    const absPath = join(root, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content);
  }
}

export async function testModelExtensions(fixtureRoot: string): Promise<void> {
  const tmpRoot = mkdtempSync(join(tmpdir(), "boundaries-ext-features-"));
  try {
    writeFixtureFiles(tmpRoot);
    symlinkSync(join(fixtureRoot, "node_modules"), join(tmpRoot, "node_modules"));

    const rootManifestMod = await import(join(tmpRoot, "manifest.ts"));
    assert.deepEqual(checkManifest(rootManifestMod.manifest), { problems: [] });

    const undeclaredPkg = boundaryLint({ manifest: rootManifestMod.manifest, package: "@ext/missing" });
    const undeclaredRule = undeclaredPkg.overrides[0]?.rules?.["eslint-js/no-restricted-syntax"] as
      | ["error", { message: string }]
      | undefined;
    assert.ok(undeclaredRule?.[1].message.includes("[undeclared-source]"));

    const pkgConfigMod = await import(join(tmpRoot, "packages/app/vite.config.ts"));
    assert.deepEqual(
      missingBoundaryRules(pkgConfigMod.default.lint, { manifest: rootManifestMod.manifest, package: "@ext/app" }),
      []
    );

    const rootRunner = createCaseRunner({ root: tmpRoot });
    const pkgRunner = createCaseRunner({ root: tmpRoot, perPackage: true });
    try {
      for (const [label, runner] of [
        ["root", rootRunner],
        ["perPackage", pkgRunner]
      ] as const) {
        const results = await runner.run(EXT_CASES);
        const failed = results.filter((r) => !r.passed);
        if (failed.length > 0) {
          const summary = failed
            .map((r) => `  ${r.case.name}: expected [${r.case.expected.join(", ")}], got [${r.reported.join(", ")}]`)
            .join("\n");
          assert.fail(`${label} runner failures:\n${summary}`);
        }
      }
    } finally {
      rootRunner.close();
      pkgRunner.close();
    }
    console.log(`ok    boundaries: ${EXT_CASES.length} extended model cases passed in both root and perPackage modes`);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}
