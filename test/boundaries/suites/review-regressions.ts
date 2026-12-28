import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  boundaryLint,
  checkManifest,
  missingBoundaryRules,
  type BoundaryManifest
} from "@perfectpan/lint-config/boundaries";

import { manifest } from "../../fixtures/boundaries/manifest.ts";

function testOverlapAndDeps(): void {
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
        in: { packages: ["@fixture/app"], files: ["packages/app/src/orders/domain/foo-*/**"] }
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
}

function testRootAreaConflicts(): void {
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
            sub: {
              path: "src/domain/sub",
              imports: [],
              external: false,
              workspace: "none",
              nodeBuiltins: false
            },
            slash: {
              path: "src/domain/",
              imports: [],
              external: false,
              workspace: "none",
              nodeBuiltins: false
            },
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
            absent: {
              path: "src/infra",
              imports: [],
              external: false,
              workspace: "none",
              nodeBuiltins: false
            }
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

function testWildcardAndOrthogonalRegions(): void {
  // Wildcard double-star prefixes deeper than scope dir or intersecting wildcard scope segments.
  const wildPrefixManifest: BoundaryManifest = {
    ...manifest,
    dynamicImportExcept: ["packages/*/src/orders/infra/fixtures/**/loader.ts"],
    syntax: [
      ...(manifest.syntax ?? []),
      {
        tag: "wild-exempt-test",
        message: "test rule",
        selectors: ["DebuggerStatement"],
        in: { packages: ["@fixture/app"], except: ["packages/*/src/orders/domain/order/**/exempt/**"] }
      },
      {
        tag: "domain-scoped-exempt",
        message: "domain only",
        selectors: ["WithStatement"],
        in: { layers: ["domain"], except: ["**/domain-only-exempt/**"] }
      }
    ]
  };
  const wildPrefixRegions = boundaryLint(wildPrefixManifest).overrides.flatMap((ov) => ov.files);
  assert.ok(wildPrefixRegions.includes("packages/app/src/orders/infra/fixtures/**/loader.ts"));
  assert.ok(wildPrefixRegions.includes("packages/app/src/orders/domain/order/adapters/**/exempt/**"));
  assert.ok(!wildPrefixRegions.includes("packages/app/src/orders/infra/**/domain-only-exempt/**"));

  // Wildcard pinned entry must not block a more specific pinned entry allowed in the same region.
  const wildPinnedManifest: BoundaryManifest = {
    ...manifest,
    packages: {
      ...manifest.packages,
      "@fixture/app": {
        ...manifest.packages["@fixture/app"]!,
        external: [...manifest.packages["@fixture/app"]!.external, "@effect/schema", "@effect/platform"]
      }
    },
    pinned: {
      "@effect/*": ["packages/app/src/bootstrap/**"],
      "@effect/schema": ["packages/app/src/orders/domain/**"]
    }
  };
  const domainOverride = boundaryLint(wildPinnedManifest).overrides.find(
    (ov) => ov.files.length === 1 && ov.files[0] === "packages/app/src/orders/domain/**"
  );
  assert.ok(domainOverride?.rules !== undefined);
  const domainRestricted = (
    domainOverride.rules["no-restricted-imports"] as [string, { patterns: Array<{ regex: string }> }]
  )[1].patterns;
  assert.ok(!domainRestricted.some((p) => new RegExp(p.regex).test("@effect/schema")));
  assert.ok(domainRestricted.some((p) => new RegExp(p.regex).test("@effect/platform")));

  // Orthogonal overlapping regions within one scope generate an intersection region carrying both rules.
  const orthoManifest: BoundaryManifest = {
    ...manifest,
    dynamicImportExcept: ["**/loader.ts"],
    pinned: {
      ...manifest.pinned,
      "fake-sdk": ["packages/app/src/orders/domain/order/**"]
    },
    syntax: [
      ...(manifest.syntax ?? []),
      {
        tag: "tsx-only-rule",
        message: "no debugger in tsx",
        selectors: ["DebuggerStatement"],
        in: { layers: ["domain"], files: ["**/*.tsx"] }
      },
      {
        tag: "infra-exempt-rule",
        message: "no with in infra",
        selectors: ["WithStatement"],
        in: { layers: ["infra"], except: ["**/cross-exempt/**"] }
      }
    ]
  };
  const orthoOverrides = boundaryLint(orthoManifest).overrides;
  const orderTsxOverride = orthoOverrides.find((ov) => ov.files[0] === "packages/app/src/orders/domain/order/**/*.tsx");
  assert.ok(orderTsxOverride?.rules !== undefined, "expected domain/order/**/*.tsx intersection region");
  const orderTsxSyntax = orderTsxOverride.rules["eslint-js/no-restricted-syntax"] as Array<
    string | { message?: string }
  >;
  assert.ok(orderTsxSyntax.some((e) => typeof e === "object" && e.message?.includes("[tsx-only-rule]")));
  const crossLoaderOverride = orthoOverrides.find(
    (ov) => ov.files[0] === "packages/app/src/orders/infra/**/cross-exempt/**/loader.ts"
  );
  assert.ok(
    crossLoaderOverride?.rules !== undefined,
    "expected infra/**/cross-exempt/**/loader.ts intersection region"
  );
  const crossLoaderSyntax = crossLoaderOverride.rules["eslint-js/no-restricted-syntax"] as Array<
    string | { message?: string }
  >;
  assert.ok(!crossLoaderSyntax.some((e) => typeof e === "object" && e.message?.includes("[dynamic-import]")));
  assert.ok(!crossLoaderSyntax.some((e) => typeof e === "object" && e.message?.includes("[infra-exempt-rule]")));
}

function testSettingsCloneAndManifestEdgeCases(): void {
  // Mutating returned settings arrays must not poison subsequent missingBoundaryRules checks.
  const generated = boundaryLint(manifest);
  (generated.settings["boundaries/additional-dependency-nodes"] as unknown[]).length = 0;
  assert.ok(missingBoundaryRules(generated, manifest).includes("settings"));

  // Hidden subpath validation and root `"."` workspace member discovery with inline pnpm-workspace.yaml.
  const hiddenSubpathManifest: BoundaryManifest = {
    ...manifest,
    layers: {
      ...manifest.layers,
      domain: { ...manifest.layers.domain!, hidden: ["@fixture/kit/nonexistent"] }
    }
  };
  assert.ok(
    checkManifest(hiddenSubpathManifest).problems.some((p) =>
      p.includes('hidden subpath "nonexistent" is not exported by @fixture/kit')
    )
  );
  const dotWsRoot = mkdtempSync(join(tmpdir(), "boundaries-dot-ws-"));
  try {
    mkdirSync(join(dotWsRoot, "src"), { recursive: true });
    writeFileSync(join(dotWsRoot, "pnpm-workspace.yaml"), 'packages:\n  - "."\n');
    writeFileSync(join(dotWsRoot, "package.json"), JSON.stringify({ name: "dot-root-pkg" }));
    writeFileSync(join(dotWsRoot, "src/index.ts"), "export const ok = 1;\n");
    const dotWsManifest: BoundaryManifest = {
      root: dotWsRoot,
      manifestPath: "boundaries.ts",
      packages: {
        "dot-root-pkg": {
          folder: ".",
          external: [],
          dependsOn: [],
          contexts: {},
          areas: {
            src: {
              path: "src",
              imports: ["src"],
              external: false,
              workspace: "none",
              nodeBuiltins: false
            }
          }
        }
      },
      layers: {},
      kinds: {}
    };
    assert.deepEqual(checkManifest(dotWsManifest), { problems: [] });
  } finally {
    rmSync(dotWsRoot, { recursive: true, force: true });
  }
}

export function testReviewRegressions(): void {
  testOverlapAndDeps();
  testRootAreaConflicts();
  testWildcardAndOrthogonalRegions();
  testSettingsCloneAndManifestEdgeCases();
}
