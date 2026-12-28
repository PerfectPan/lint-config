import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { boundaryLint, checkManifest, type BoundaryManifest } from "@perfectpan/lint-config/boundaries";

import { manifest } from "../manifest.ts";

export function testReviewRegressions(): void {
  // Suffix-prefix overlap specialization for `**/` globs and wildcard segment intersection (`foo-*`).
  const overlapManifest: BoundaryManifest = {
    ...manifest,
    dynamicImportExcept: ["**/orders/infra/loader.ts", "**/domain/order/**"],
    syntax: [
      ...(manifest.syntax ?? []),
      {
        tag: "foo-star-test",
        message: "test rule",
        selectors: ["DebuggerStatement"],
        in: { layers: ["domain"], files: ["packages/app/src/orders/domain/foo-*/**"] }
      }
    ]
  };
  const overlapRegions = boundaryLint(overlapManifest).overrides.flatMap((ov) => ov.files);
  assert.ok(overlapRegions.includes("packages/app/src/orders/infra/loader.ts"));
  assert.ok(overlapRegions.includes("packages/app/src/orders/domain/order/**"));
  assert.ok(overlapRegions.includes("packages/app/src/orders/domain/order/adapters/**"));
  assert.ok(overlapRegions.includes("packages/app/src/orders/domain/foo-*/adapters/**"));

  // Overlapping dependsOn: package-level type-only must not shadow a narrower `from` value grant.
  const overlapDepManifest: BoundaryManifest = {
    ...manifest,
    packages: {
      ...manifest.packages,
      "@fixture/app": {
        ...manifest.packages["@fixture/app"]!,
        dependsOn: [
          { package: "@fixture/kit", kind: "type" },
          { package: "@fixture/kit", subpaths: ["spi"], kind: "value", from: ["src/bootstrap/**"] }
        ]
      }
    }
  };
  const appDepOverride = boundaryLint(overlapDepManifest).overrides[0];
  assert.ok(appDepOverride?.rules !== undefined);
  const appPolicies = (
    appDepOverride.rules["boundaries/dependencies"] as [string, { policies: Array<Record<string, unknown>> }]
  )[1].policies;
  const firstTypesOnlyIdx = appPolicies.findIndex(
    (p) => typeof p.message === "string" && p.message.includes("[types-only]") && p.message.includes("@fixture/kit")
  );
  let lastBootstrapSpiAllowIdx = -1;
  for (let i = 0; i < appPolicies.length; i += 1) {
    const p = appPolicies[i]!;
    const from = p.from as { file?: { path?: string[] } } | undefined;
    const allow = p.allow as
      | { to?: { module?: { source?: string; internalPath?: string } }; dependency?: unknown }
      | undefined;
    if (
      from?.file?.path?.includes("packages/app/src/bootstrap/**") === true &&
      allow?.to?.module?.source === "@fixture/kit" &&
      allow.to.module.internalPath === "spi" &&
      allow.dependency === undefined
    ) {
      lastBootstrapSpiAllowIdx = i;
    }
  }
  assert.ok(firstTypesOnlyIdx >= 0 && lastBootstrapSpiAllowIdx > firstTypesOnlyIdx);

  // Root context may coexist with file-level areas (e.g. agent-kit shell files).
  const rootAreaRoot = mkdtempSync(join(tmpdir(), "boundaries-root-area-"));
  try {
    mkdirSync(join(rootAreaRoot, "src/domain"), { recursive: true });
    writeFileSync(join(rootAreaRoot, "package.json"), JSON.stringify({ name: "root-area-pkg" }));
    writeFileSync(join(rootAreaRoot, "src/shell.ts"), "export const s = 1;\n");
    writeFileSync(join(rootAreaRoot, "src/domain/a.ts"), "export const a = 1;\n");
    const rootAreaManifest: BoundaryManifest = {
      root: rootAreaRoot,
      manifestPath: "boundaries.ts",
      packages: {
        "root-area-pkg": {
          folder: ".",
          external: [],
          dependsOn: [],
          contexts: { pkg: { kind: "business", directory: ".", dependsOn: [] } },
          areas: {
            shell: {
              path: "src/shell.ts",
              imports: [],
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
          upstream: "type",
          nodeBuiltins: false
        }
      },
      kinds: { business: ["domain"] }
    };
    assert.deepEqual(checkManifest(rootAreaManifest), { problems: [] });

    // Conflicting directory-level areas (child, trailing slash, wildcard layer, absent layer) and unknown layer ref.
    const conflictManifest: BoundaryManifest = {
      ...rootAreaManifest,
      packages: {
        "root-area-pkg": {
          ...rootAreaManifest.packages["root-area-pkg"]!,
          areas: {
            sub: { path: "src/domain/sub", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            slash: { path: "src/domain/", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            wildExact: {
              path: "src/ext/order/adapters",
              imports: [],
              external: false,
              workspace: "none",
              nodeBuiltins: false
            },
            wildChild: {
              path: "src/ext/order/adapters/sub",
              imports: [],
              external: false,
              workspace: "none",
              nodeBuiltins: false
            },
            wildParent: {
              path: "src/ext/order",
              imports: [],
              external: false,
              workspace: "none",
              nodeBuiltins: false
            },
            wildSibling: {
              path: "src/ext/order/other",
              imports: [],
              external: false,
              workspace: "none",
              nodeBuiltins: false
            },
            absent: { path: "src/infra", imports: [], external: false, workspace: "none", nodeBuiltins: false }
          }
        }
      },
      layers: {
        ...rootAreaManifest.layers,
        domain: { ...rootAreaManifest.layers.domain!, imports: ["domain", "typo-layer"] },
        adapters: {
          path: "ext/*/adapters",
          imports: ["domain"],
          external: false,
          workspace: "none",
          upstream: "type",
          nodeBuiltins: false
        },
        infra: {
          path: "infra",
          imports: ["domain"],
          external: false,
          workspace: "none",
          upstream: "type",
          nodeBuiltins: true
        }
      },
      kinds: { business: ["domain", "adapters"] }
    };
    const conflictProblems = checkManifest(conflictManifest).problems;
    for (const needle of [
      "cannot share the package with areas (sub, slash, wildExact, wildChild, wildParent, absent)",
      'layer "domain": imports unknown layer "typo-layer"'
    ]) {
      assert.ok(
        conflictProblems.some((p) => p.includes(needle)),
        `expected problem containing "${needle}", got:\n${conflictProblems.join("\n")}`
      );
    }
  } finally {
    rmSync(rootAreaRoot, { recursive: true, force: true });
  }
}
