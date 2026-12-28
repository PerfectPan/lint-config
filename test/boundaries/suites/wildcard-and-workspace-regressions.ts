import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

import { manifest } from "../../fixtures/boundaries/manifest.ts";

function testGlobstarOrthogonalIntersection(): void {
  const orthoManifest: BoundaryManifest = {
    ...manifest,
    dynamicImportExcept: ["packages/app/src/orders/infra/sub/**/loader.ts"],
    syntax: [
      ...(manifest.syntax ?? []),
      {
        tag: "infra-exempt-rule",
        message: "no with in infra",
        selectors: ["WithStatement"],
        in: { layers: ["infra"], except: ["**/cross-exempt/**"] }
      }
    ]
  };
  const overrides = boundaryLint(orthoManifest).overrides;
  const target = overrides.find(
    (ov) => ov.files[0] === "packages/app/src/orders/infra/sub/**/cross-exempt/**/loader.ts"
  );
  assert.ok(target?.rules !== undefined, "expected sub/**/cross-exempt/**/loader.ts intersection region");
  const syntax = target.rules["eslint-js/no-restricted-syntax"] as Array<string | { message?: string }>;
  assert.ok(!syntax.some((entry) => typeof entry === "object" && entry.message?.includes("[dynamic-import]")));
  assert.ok(!syntax.some((entry) => typeof entry === "object" && entry.message?.includes("[infra-exempt-rule]")));
}

function testWildcardPinnedNarrowAndNodeBuiltins(): void {
  const narrowManifest: BoundaryManifest = {
    ...manifest,
    packages: {
      ...manifest.packages,
      "@fixture/app": {
        ...manifest.packages["@fixture/app"]!,
        external: [...manifest.packages["@fixture/app"]!.external, "@effect/schema-json", "@effect/platform"]
      }
    },
    pinned: {
      "@effect/*": ["packages/app/src/bootstrap/**"],
      "@effect/schema*": ["packages/app/src/orders/domain/**"],
      "node:*": ["packages/app/src/bootstrap/**"],
      "node:path": ["packages/app/src/orders/infra/**"]
    }
  };
  const overrides = boundaryLint(narrowManifest).overrides;
  const domainOverride = overrides.find(
    (ov) => ov.files.length === 1 && ov.files[0] === "packages/app/src/orders/domain/**"
  );
  assert.ok(domainOverride?.rules !== undefined);
  const domainPatterns = (
    domainOverride.rules["no-restricted-imports"] as [string, { patterns: Array<{ regex: string }> }]
  )[1].patterns;
  assert.ok(!domainPatterns.some((p) => new RegExp(p.regex).test("@effect/schema-json")));
  assert.ok(domainPatterns.some((p) => new RegExp(p.regex).test("@effect/platform")));

  const infraOverride = overrides.find(
    (ov) => ov.files.length === 1 && ov.files[0] === "packages/app/src/orders/infra/**"
  );
  assert.ok(infraOverride?.rules !== undefined);
  const infraPatterns = (
    infraOverride.rules["no-restricted-imports"] as [string, { patterns: Array<{ regex: string }> }]
  )[1].patterns;
  assert.ok(!infraPatterns.some((p) => new RegExp(p.regex).test("node:path")));
  assert.ok(infraPatterns.some((p) => new RegExp(p.regex).test("node:fs")));
}

function testNodeBuiltinsPolicyNotSharedMutable(): void {
  const generated = boundaryLint(manifest);
  const depOverride = generated.overrides[0];
  assert.ok(depOverride?.rules !== undefined);
  const policies = (
    depOverride.rules["boundaries/dependencies"] as [string, { policies: Array<{ allow?: { to?: unknown } }> }]
  )[1].policies;
  const nodeAllow = policies.find(
    (policy) =>
      Array.isArray(policy.allow?.to) &&
      policy.allow.to.some(
        (entry) =>
          typeof entry === "object" &&
          entry !== null &&
          "module" in entry &&
          (entry.module as { origin?: string }).origin === "core"
      )
  );
  assert.ok(nodeAllow !== undefined);
  (nodeAllow.allow!.to as unknown[]).length = 0;
  assert.ok(missingBoundaryRules(generated, manifest).includes("overrides"));
  const fresh = boundaryLint(manifest);
  assert.deepEqual(missingBoundaryRules(fresh, manifest), []);
}

function testWorkspaceGlobsAndIgnoreDot(): void {
  const root = mkdtempSync(join(tmpdir(), "boundaries-ws-globs-"));
  try {
    mkdirSync(join(root, "packages/a/src"), { recursive: true });
    mkdirSync(join(root, "packages/b/src"), { recursive: true });
    writeFileSync(join(root, "pnpm-workspace.yaml"), 'packages:\n  - "packages/{a,b}"\n  - "."\n');
    writeFileSync(join(root, "package.json"), JSON.stringify({ private: true }));
    writeFileSync(join(root, "packages/a/package.json"), JSON.stringify({ name: "@flow/a" }));
    writeFileSync(join(root, "packages/b/package.json"), JSON.stringify({ name: "@flow/b" }));
    writeFileSync(join(root, "packages/a/src/index.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "packages/b/src/index.ts"), "export const b = 1;\n");

    const pkgRule = (folder: string) => ({
      folder,
      external: [],
      dependsOn: [],
      contexts: {},
      areas: {
        src: { path: "src", imports: ["src"], external: false, workspace: "none" as const, nodeBuiltins: false }
      }
    });
    const wsManifest: BoundaryManifest = {
      root,
      manifestPath: "boundaries.ts",
      packages: { "@flow/a": pkgRule("packages/a"), "@flow/b": pkgRule("packages/b") },
      layers: {},
      kinds: {}
    };
    assert.deepEqual(checkManifest(wsManifest), { problems: [] });

    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@flow/root", private: true }));
    assert.deepEqual(checkManifest(wsManifest, { ignoreFolders: ["."] }), { problems: [] });

    // Character-class glob `[a-b]` in block-list form expands normally.
    writeFileSync(join(root, "pnpm-workspace.yaml"), 'packages:\n  - "packages/[a-b]*"\n  - "."\n');
    assert.deepEqual(checkManifest(wsManifest, { ignoreFolders: ["."] }), { problems: [] });

    // Inline flow syntax (same line or indented next line) fails closed instead of silently ignoring packages.
    for (const inline of ['packages: ["packages/*", "."]\n', 'packages:\n  ["packages/*", "."]\n']) {
      writeFileSync(join(root, "pnpm-workspace.yaml"), inline);
      assert.deepEqual(checkManifest(wsManifest, { ignoreFolders: ["."] }), {
        problems: ['pnpm-workspace.yaml: inline "packages:" value is not supported; use a block list ("- ...")']
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function testRunnerPerPackageConfigAndRollback(): Promise<void> {
  const perPkgMissing = createCaseRunner({ root: manifest.root, perPackage: true });
  try {
    await assert.rejects(
      () => perPkgMissing.run([allowed("missing-pkg-config", "packages/kit", "src/index.ts", "")]),
      /Cannot wrap missing config file: vite\.config\.ts/
    );
  } finally {
    perPkgMissing.close();
  }

  const root = mkdtempSync(join(tmpdir(), "boundaries-rollback-"));
  try {
    mkdirSync(join(root, "packages/app/src/collision-dir"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "rollback-fixture" }));
    writeFileSync(join(root, "vite.config.ts"), "export default {};\n");
    let copyDir = "";
    const runner = createCaseRunner({
      root,
      prepare: (copy) => {
        copyDir = copy;
        // Ensure the collision target exists inside the temp copy (untracked files are not copied by git/cp).
        mkdirSync(join(copy, "packages/app/src/collision-dir"), { recursive: true });
      }
    });
    try {
      await assert.rejects(() =>
        runner.run([
          allowed("created-before-failure", "packages/app", "src/temp-sub/first.ts", "export const a = 1;"),
          allowed("write-collides-with-dir", "packages/app", "src/collision-dir", "export const b = 2;")
        ])
      );
      assert.ok(copyDir !== "", "prepare hook should have captured temp copy path");
      assert.ok(!existsSync(join(copyDir, "packages/app/src/temp-sub")));

      // Single case where mkdirSync succeeds and writeFileSync fails (ENAMETOOLONG) must still roll back the created dir.
      await assert.rejects(() =>
        runner.run([allowed("write-fails", "packages/app", `src/write-fail-dir/${"a".repeat(300)}.ts`, "export {};")])
      );
      assert.ok(!existsSync(join(copyDir, "packages/app/src/write-fail-dir")));
    } finally {
      runner.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function testWildcardAndWorkspaceRegressions(): Promise<void> {
  testGlobstarOrthogonalIntersection();
  testWildcardPinnedNarrowAndNodeBuiltins();
  testNodeBuiltinsPolicyNotSharedMutable();
  testWorkspaceGlobsAndIgnoreDot();
  await testRunnerPerPackageConfigAndRollback();
}
