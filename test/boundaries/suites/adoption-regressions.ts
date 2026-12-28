import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  boundaryLint,
  checkManifest,
  createCaseRunner,
  fresh,
  rejects,
  type BoundaryManifest
} from "@perfectpan/lint-config/boundaries";

function makeTempWorkspace(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function testBundledAndPrivateDeps(): void {
  const dir = makeTempWorkspace("boundaries-deps-");
  try {
    mkdirSync(join(dir, "packages/shell/src"), { recursive: true });
    mkdirSync(join(dir, "packages/lib/src"), { recursive: true });
    writeFileSync(join(dir, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n');
    writeFileSync(
      join(dir, "packages/shell/package.json"),
      JSON.stringify({
        name: "@t/shell",
        private: false,
        dependencies: { "@t/lib": "workspace:*", "inlined-dep": "1.0.0" },
        devDependencies: { "dev-only-dep": "1.0.0" }
      })
    );
    writeFileSync(join(dir, "packages/shell/src/index.ts"), "export const s = 1;\n");
    writeFileSync(
      join(dir, "packages/lib/package.json"),
      JSON.stringify({
        name: "@t/lib",
        private: true,
        devDependencies: { "inlined-dep": "1.0.0", "private-dev-dep": "1.0.0" }
      })
    );
    writeFileSync(join(dir, "packages/lib/src/index.ts"), "export const l = 1;\n");

    const base: BoundaryManifest = {
      root: dir,
      manifestPath: "boundaries.ts",
      packages: {
        "@t/shell": {
          folder: "packages/shell",
          external: [],
          bundledExternal: ["inlined-dep"],
          dependsOn: [{ package: "@t/lib" }],
          contexts: {},
          areas: { src: { path: "src", imports: [], external: true, workspace: "any", nodeBuiltins: false } }
        },
        "@t/lib": {
          folder: "packages/lib",
          external: ["inlined-dep", "private-dev-dep"],
          dependsOn: [],
          contexts: {},
          areas: { src: { path: "src", imports: [], external: true, workspace: "none", nodeBuiltins: false } }
        }
      },
      layers: {},
      kinds: {}
    };
    assert.deepEqual(checkManifest(base), { problems: [] });

    // `bundledExternal` does not grant import access in own `src/`.
    const allPolicies = (
      boundaryLint(base).overrides[0]!.rules!["boundaries/dependencies"] as [
        string,
        {
          policies: Array<{
            from?: { element?: { type?: string } };
            allow?: { dependency?: { source?: string[] } };
          }>;
        }
      ]
    )[1].policies;
    assert.equal(
      allPolicies.some(
        (p) =>
          p.from?.element?.type?.startsWith("@t/shell:") === true &&
          p.allow?.dependency?.source?.includes("inlined-dep") === true
      ),
      false
    );

    const bad: BoundaryManifest = {
      ...base,
      packages: {
        "@t/shell": {
          ...base.packages["@t/shell"]!,
          external: ["dev-only-dep", "dup-dep"],
          bundledExternal: ["missing-dep", "dup-dep", "scope/sub", "orphan-dep"]
        },
        "@t/lib": base.packages["@t/lib"]!
      }
    };
    writeFileSync(
      join(dir, "packages/shell/package.json"),
      JSON.stringify({
        name: "@t/shell",
        private: false,
        dependencies: { "@t/lib": "workspace:*", "dup-dep": "1.0.0", "orphan-dep": "1.0.0" },
        devDependencies: { "dev-only-dep": "1.0.0" }
      })
    );
    const problems = checkManifest(bad).problems;
    for (const needle of [
      'bundledExternal entry "scope/sub" must be a bare package name',
      "bundledExternal entry dup-dep duplicates external",
      "bundledExternal entry missing-dep is not in package.json dependencies",
      "bundledExternal entry orphan-dep is not declared in external of any workspace package",
      "external references dev-only-dep which is not in dependencies/peerDependencies/optionalDependencies"
    ]) {
      assert.ok(
        problems.some((p) => p.includes(needle)),
        `expected problem containing "${needle}", got:\n${problems.join("\n")}`
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function testIgnoreFolders(): void {
  const dir = makeTempWorkspace("boundaries-ignore-");
  try {
    mkdirSync(join(dir, "packages/core/src"), { recursive: true });
    mkdirSync(join(dir, "apps/web"), { recursive: true });
    mkdirSync(join(dir, "infra/tools"), { recursive: true });
    writeFileSync(join(dir, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n  - "apps/*"\n  - "infra/*"\n');
    writeFileSync(join(dir, "packages/core/package.json"), JSON.stringify({ name: "@i/core" }));
    writeFileSync(join(dir, "packages/core/src/index.ts"), "export const c = 1;\n");
    writeFileSync(join(dir, "apps/web/package.json"), JSON.stringify({ name: "@i/web" }));
    writeFileSync(join(dir, "infra/tools/package.json"), JSON.stringify({ name: "@i/tools" }));

    const m: BoundaryManifest = {
      root: dir,
      manifestPath: "boundaries.ts",
      packages: {
        "@i/core": {
          folder: "packages/core",
          external: [],
          dependsOn: [],
          contexts: {},
          areas: { src: { path: "src", imports: [], external: false, workspace: "none", nodeBuiltins: false } }
        }
      },
      layers: {},
      kinds: {}
    };
    assert.deepEqual(checkManifest(m, { ignoreFolders: ["apps/*", "infra/*"] }), { problems: [] });

    const problems = checkManifest(m, { ignoreFolders: ["packages/*", "infra/*", "nope/*"] }).problems;
    for (const needle of [
      "@i/core: declared package folder (packages/core) matches ignoreFolders",
      "undeclared workspace package @i/web (apps/web)",
      'ignoreFolders pattern "nope/*" matched no workspace package'
    ]) {
      assert.ok(
        problems.some((p) => p.includes(needle)),
        `expected problem containing "${needle}", got:\n${problems.join("\n")}`
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function testOptionalEntryAreaPathAndBraceRegions(): void {
  const dir = makeTempWorkspace("boundaries-entry-brace-");
  try {
    mkdirSync(join(dir, "src/lanes/application"), { recursive: true });
    mkdirSync(join(dir, "src/lease/application"), { recursive: true });
    mkdirSync(join(dir, "src/lock/application"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "brace-pkg", private: true }));
    writeFileSync(join(dir, "src/index.ts"), "export const i = 1;\n");
    writeFileSync(join(dir, "src/lanes/application/a.ts"), "export const a = 1;\n");
    writeFileSync(join(dir, "src/lease/application/b.ts"), "export const b = 1;\n");
    writeFileSync(join(dir, "src/lock/application/c.ts"), "export const c = 1;\n");

    const m: BoundaryManifest = {
      root: dir,
      manifestPath: "boundaries.ts",
      packages: {
        "brace-pkg": {
          folder: ".",
          external: [],
          dependsOn: [],
          entries: [{ file: "src/index.ts" }],
          contexts: { root: { kind: "k", directory: ".", dependsOn: [] } },
          areas: { entry: { imports: [], external: false, workspace: "none", nodeBuiltins: false } }
        }
      },
      layers: {
        app: {
          path: "{lanes,lease,lock}/application",
          imports: [],
          external: false,
          workspace: "none",
          upstream: "type",
          nodeBuiltins: false
        }
      },
      kinds: { k: ["app"] },
      pinned: { "pinned-mod": ["src/lanes/application/**", "src/lease/application/**"] }
    };
    assert.deepEqual(checkManifest(m), { problems: [] });

    const lint = boundaryLint(m);
    const lockOverride = lint.overrides.find((ov) => ov.files.includes("src/lock/application/**"));
    assert.ok(lockOverride !== undefined, "expected expanded region for src/lock/application/**");
    const restricted = lockOverride.rules?.["no-restricted-imports"] as
      | [string, { patterns?: Array<{ regex?: string }> }]
      | undefined;
    assert.ok(
      restricted?.[1].patterns?.some((p) => p.regex?.includes("pinned-mod") === true) === true,
      "expected src/lock/application/** to still ban pinned-mod"
    );
    const leaseOverride = lint.overrides.find((ov) => ov.files.includes("src/lease/application/**"));
    assert.equal(leaseOverride?.excludeFiles?.includes("src/lock/application/**") ?? false, false);
    assert.equal(leaseOverride?.excludeFiles?.includes("src/{lanes,lease,lock}/application/**") ?? false, false);

    // Missing path on a non-entry area still fails checkManifest.
    const badArea: BoundaryManifest = {
      ...m,
      packages: {
        "brace-pkg": {
          ...m.packages["brace-pkg"]!,
          areas: { stray: { imports: [], external: false, workspace: "none", nodeBuiltins: false } }
        }
      }
    };
    assert.ok(checkManifest(badArea).problems.some((p) => p.includes('area "stray" requires a path')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testSlashContextAndEscapeVsUnresolved(root: string): Promise<void> {
  const runner = createCaseRunner({
    root,
    prepare: (copy) => {
      mkdirSync(join(copy, "scripts-outside"), { recursive: true });
      writeFileSync(join(copy, "scripts-outside/tool.ts"), "export const tool = 1;\n");

      const cfgPath = join(copy, "vite.config.ts");
      writeFileSync(
        cfgPath,
        [
          'import { defineConfig } from "vite-plus";',
          'import { defineLint } from "@perfectpan/lint-config/vite-plus";',
          'import { manifest } from "./manifest.ts";',
          'const { feed: _feed, ...otherContexts } = manifest.packages["@fixture/app"].contexts;',
          "const slashManifest = {",
          "  ...manifest,",
          "  packages: {",
          "    ...manifest.packages,",
          '    "@fixture/app": {',
          '      ...manifest.packages["@fixture/app"],',
          "      contexts: {",
          "        ...otherContexts,",
          '        "integrations/feed": {',
          '          kind: "technical",',
          '          directory: "integrations/feed",',
          "          dependsOn: []",
          "        }",
          "      }",
          "    }",
          "  }",
          "};",
          "export default defineConfig({ lint: defineLint({ boundaries: slashManifest }) });",
          ""
        ].join("\n")
      );
    }
  });
  try {
    const results = await runner.run([
      rejects(
        "slash context key reports [context-dependency] instead of untagged fallback",
        "packages/app",
        fresh("src/integrations/feed/infra/client.ts"),
        'import { placeOrder } from "../../../orders/public.js";\nexport const x = placeOrder;\n',
        "context-dependency"
      ),
      rejects(
        "existing file outside src reports [relative-escape] rather than [unresolved]",
        "packages/app",
        fresh("src/integrations/feed/infra/client.ts"),
        'import { tool } from "../../../../../../scripts-outside/tool.js";\nexport const x = tool;\n',
        "relative-escape"
      ),
      rejects(
        "missing local file still reports [unresolved]",
        "packages/app",
        fresh("src/integrations/feed/infra/client.ts"),
        'import { missing } from "./does-not-exist.js";\nexport const x = missing;\n',
        "unresolved"
      )
    ]);
    for (const result of results) {
      assert.equal(
        result.passed,
        true,
        `${result.case.name}: expected [${result.case.expected.join(", ")}], got [${result.reported.join(", ")}]`
      );
    }
  } finally {
    runner.close();
  }
}

export async function testAdoptionRegressions(root: string): Promise<void> {
  testBundledAndPrivateDeps();
  testIgnoreFolders();
  testOptionalEntryAreaPathAndBraceRegions();
  await testSlashContextAndEscapeVsUnresolved(root);
  console.log("ok    boundaries: adoption regressions passed");
}
