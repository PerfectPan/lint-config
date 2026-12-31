import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
  type BoundaryManifest
} from "@perfectpan/lint-config/boundaries";
import { defineLint } from "@perfectpan/lint-config/vite-plus";

const write = (base: string, rel: string, content: string): void => {
  const full = join(base, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
};

function makeLayoutManifest(base: string, extra: Partial<BoundaryManifest> = {}): BoundaryManifest {
  const pureDomain = {
    allow: ["*/{value-objects,services,errors,factories,adapters}/*.{ts,tsx}"],
    forbid: [
      "{value-objects,services,errors,factories,adapters,aggregates,entities,events,spi,policies,repository}/**"
    ]
  };
  return {
    root: realpathSync.native(base),
    manifestPath: "manifest.ts",
    packages: {
      "@layout/app": {
        folder: ".",
        external: ["fake-schema"],
        dependsOn: [],
        contexts: {
          billing: {
            kind: "business",
            entry: "index.ts",
            forbidInternalIndex: true,
            layerLayouts: {
              domain: {
                ...pureDomain,
                allow: [...pureDomain.allow, "ledger/{aggregates,entities,events}/*.{ts,tsx}"]
              }
            },
            dependsOn: []
          },
          pricing: {
            kind: "policy",
            entry: "index.ts",
            forbidInternalIndex: true,
            layerLayouts: {
              lib: { allow: ["decode.ts"] }
            },
            dependsOn: []
          },
          storage: {
            kind: "technical",
            entry: "index.ts",
            forbidInternalIndex: true,
            dependsOn: []
          },
          feed: {
            kind: "extension",
            directory: "integrations/feed",
            entry: "index.ts",
            forbidInternalIndex: true,
            dependsOn: []
          }
        },
        areas: {
          entry: { path: "src/app", imports: ["context:billing", "context:pricing", "context:storage", "context:feed"], external: false, workspace: "none", nodeBuiltins: false },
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
        layout: pureDomain
      },
      adapters: {
        path: "domain/*/adapters",
        imports: ["domain", "adapters", "lib", "area:kernel"],
        external: ["fake-schema"],
        workspace: "none",
        upstream: "type",
        nodeBuiltins: false
      },
      application: {
        path: "application",
        imports: ["domain", "adapters", "application", "area:kernel"],
        external: false,
        workspace: "none",
        upstream: "value",
        nodeBuiltins: false,
        layout: {
          allow: ["ports.ts", "errors.ts", "{use-cases,services}/**/*.{ts,tsx}"]
        }
      },
      infra: {
        path: "infra",
        imports: ["domain", "adapters", "application", "infra", "area:kernel"],
        external: false,
        workspace: "none",
        upstream: "value",
        nodeBuiltins: true,
        layout: {
          allow: ["{repository,models,factories}/**/*.{ts,tsx}"]
        }
      },
      "technical-infra": {
        path: "infra",
        imports: ["lib", "technical-infra", "area:kernel"],
        external: false,
        workspace: "none",
        upstream: "value",
        nodeBuiltins: true
      },
      lib: {
        path: "lib",
        imports: ["lib", "area:kernel"],
        external: ["fake-schema"],
        workspace: "none",
        upstream: "type",
        nodeBuiltins: false
      },
      extension: {
        path: "*",
        imports: ["extension", "area:kernel"],
        external: false,
        workspace: "none",
        upstream: "value",
        nodeBuiltins: true
      }
    },
    kinds: {
      business: ["domain", "adapters", "application", "infra", "lib"],
      policy: ["domain", "adapters", "lib"],
      technical: ["lib", "technical-infra"],
      extension: ["extension"]
    },
    syntax: [
      {
        tag: "no-new-date",
        message: "pass a clock",
        selectors: ["NewExpression[callee.name='Date']"],
        in: { layers: ["domain", "adapters", "lib"] }
      }
    ],
    ...extra
  };
}

const LAYOUT_MANIFEST_FILE = `
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
const pureDomain = {
  allow: ["*/{value-objects,services,errors,factories,adapters}/*.{ts,tsx}"],
  forbid: ["{value-objects,services,errors,factories,adapters,aggregates,entities,events,spi,policies,repository}/**"]
};
export const manifest = {
  root: realpathSync.native(fileURLToPath(new URL(".", import.meta.url))),
  manifestPath: "manifest.ts",
  packages: {
    "@layout/app": {
      folder: ".",
      external: ["fake-schema"],
      dependsOn: [],
      contexts: {
        billing: {
          kind: "business",
          entry: "index.ts",
          forbidInternalIndex: true,
          layerLayouts: {
            domain: {
              ...pureDomain,
              allow: [...pureDomain.allow, "ledger/{aggregates,entities,events}/*.{ts,tsx}"]
            }
          },
          dependsOn: []
        },
        pricing: {
          kind: "policy",
          entry: "index.ts",
          forbidInternalIndex: true,
          layerLayouts: { lib: { allow: ["decode.ts"] } },
          dependsOn: []
        },
        storage: {
          kind: "technical",
          entry: "index.ts",
          forbidInternalIndex: true,
          dependsOn: []
        },
        feed: {
          kind: "extension",
          directory: "integrations/feed",
          entry: "index.ts",
          forbidInternalIndex: true,
          dependsOn: []
        }
      },
      areas: {
        entry: { path: "src/app", imports: ["context:billing", "context:pricing", "context:storage", "context:feed"], external: false, workspace: "none", nodeBuiltins: false },
        kernel: { path: "src/kernel", imports: ["kernel"], external: false, workspace: "none", nodeBuiltins: false }
      }
    }
  },
  layers: {
    domain: { path: "domain", imports: ["domain", "area:kernel"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: pureDomain },
    adapters: { path: "domain/*/adapters", imports: ["domain", "adapters", "lib", "area:kernel"], external: ["fake-schema"], workspace: "none", upstream: "type", nodeBuiltins: false },
    application: { path: "application", imports: ["domain", "adapters", "application", "area:kernel"], external: false, workspace: "none", upstream: "value", nodeBuiltins: false, layout: { allow: ["ports.ts", "errors.ts", "{use-cases,services}/**/*.{ts,tsx}"] } },
    infra: { path: "infra", imports: ["domain", "adapters", "application", "infra", "area:kernel"], external: false, workspace: "none", upstream: "value", nodeBuiltins: true, layout: { allow: ["{repository,models,factories}/**/*.{ts,tsx}"] } },
    "technical-infra": { path: "infra", imports: ["lib", "technical-infra", "area:kernel"], external: false, workspace: "none", upstream: "value", nodeBuiltins: true },
    lib: { path: "lib", imports: ["lib", "area:kernel"], external: ["fake-schema"], workspace: "none", upstream: "type", nodeBuiltins: false },
    extension: { path: "*", imports: ["extension", "area:kernel"], external: false, workspace: "none", nodeBuiltins: true }
  },
  kinds: {
    business: ["domain", "adapters", "application", "infra", "lib"],
    policy: ["domain", "adapters", "lib"],
    technical: ["lib", "technical-infra"],
    extension: ["extension"]
  },
  syntax: [
    {
      tag: "no-new-date",
      message: "pass a clock",
      selectors: ["NewExpression[callee.name='Date']"],
      in: { layers: ["domain", "adapters", "lib"] }
    }
  ]
};
`;

function testBackwardsCompatibility(fixtureRoot: string, baseManifest: BoundaryManifest): void {
  const generated = boundaryLint(baseManifest);
  assert.ok(
    !generated.jsPlugins.some((p) => typeof p === "object" && p.name === "boundary-layout"),
    "manifests without layout or forbidInternalIndex must not load boundary-layout plugin"
  );
  assert.ok(fixtureRoot.length > 0);
}

function testManifestValidationAndCoverage(): void {
  const dir = mkdtempSync(join(tmpdir(), "layout-manifest-"));
  try {
    write(dir, "package.json", JSON.stringify({ name: "@layout/app", private: true, dependencies: { "fake-schema": "1.0.0" } }));
    write(dir, "src/kernel/index.ts", "export const k = 1;\n");
    write(dir, "src/app/main.ts", "export const m = 1;\n");
    write(dir, "src/billing/index.ts", "export { a } from './domain/ledger/aggregates/book.js';\n");
    write(dir, "src/billing/domain/ledger/aggregates/book.ts", "export const a = 1;\n");
    write(dir, "src/billing/domain/ledger/aggregates/book.test.ts", "export {};\n");
    write(dir, "src/billing/application/ports.ts", "export const p = 1;\n");
    write(dir, "src/billing/application/ports.test.ts", "export {};\n");
    write(dir, "src/billing/infra/repository/store.ts", "export const s = 1;\n");
    write(dir, "src/pricing/index.ts", "export { r } from './domain/rules/services/quote.js';\n");
    write(dir, "src/pricing/domain/rules/services/quote.ts", "export const r = 1;\n");
    write(dir, "src/pricing/domain/rules/adapters/wire.ts", "export const w = 1;\n");
    write(dir, "src/pricing/lib/decode.ts", "export const d = 1;\n");
    write(dir, "src/storage/index.ts", "export { st } from './infra/file.js';\n");
    write(dir, "src/storage/infra/file.ts", "export const st = 1;\n");
    write(dir, "src/storage/lib/fmt.ts", "export const f = 1;\n");
    write(dir, "src/integrations/feed/index.ts", "export { fd } from './client/http.js';\n");
    write(dir, "src/integrations/feed/client/http.ts", "export const fd = 1;\n");

    const clean = makeLayoutManifest(dir);
    assert.deepEqual(checkManifest(clean).problems, []);

    // Mixed kindGated + normalized ./infra vs infra + inactive {infra,storage} does not shadow active infra.
    const mixed = makeLayoutManifest(dir);
    const mixedManifest: BoundaryManifest = {
      ...mixed,
      layers: {
        ...mixed.layers,
        infra: { ...mixed.layers.infra!, path: "./infra" },
        "technical-infra": { ...mixed.layers["technical-infra"]!, kindGated: false },
        "extra-alias": {
          path: "{infra,storage}",
          imports: ["lib"],
          external: false,
          workspace: "none",
          upstream: "type",
          nodeBuiltins: false
        }
      }
    };
    write(dir, "src/pricing/infra/bad.ts", "export const b = 1;\n");
    write(dir, "src/pricing/storage/bad.ts", "export const s = 1;\n");
    const mixedProblems = checkManifest(mixedManifest).problems;
    assert.equal(mixedProblems.length, 2, mixedProblems.join(" | "));
    assert.ok(mixedProblems.some((p) => p.includes("src/pricing/infra/bad.ts") && p.includes('layer "infra/"')));
    assert.ok(mixedProblems.some((p) => p.includes("src/pricing/storage/bad.ts") && p.includes('layer "storage/"')));
    rmSync(join(dir, "src/pricing/infra"), { recursive: true, force: true });
    rmSync(join(dir, "src/pricing/storage"), { recursive: true, force: true });

    // Malformed layout configs return { problems } without throwing TypeError.
    const baseMalformed = makeLayoutManifest(dir);
    const malformedPkg = baseMalformed.packages["@layout/app"]!;
    const malformed: BoundaryManifest = {
      ...baseMalformed,
      packages: {
        ...baseMalformed.packages,
        "@layout/app": {
          ...malformedPkg,
          contexts: {
            ...malformedPkg.contexts,
            pricing: {
              ...malformedPkg.contexts.pricing!,
              layerLayouts: {
                missing: { allow: ["**/*.ts"] },
                infra: { allow: ["**/*.ts"] },
                domain: { allow: ["{../outside,ok}/**", "C:\\abs\\*.ts"] }
              }
            },
            billing: {
              ...malformedPkg.contexts.billing!,
              layerLayouts: {
                domain: {} as { allow: string[] }
              }
            }
          }
        }
      }
    };
    const cfgProblems = checkManifest(malformed).problems;
    assert.ok(cfgProblems.some((p) => p.includes('unknown layer "missing"')));
    assert.ok(cfgProblems.some((p) => p.includes('not enabled by kind "policy"')));
    assert.ok(cfgProblems.some((p) => p.includes("{../outside,ok}/**")));
    assert.ok(cfgProblems.some((p) => p.includes("C:\\abs\\*.ts")));
    assert.ok(cfgProblems.some((p) => p.includes("layout.allow must be a non-empty array")));

    // Brace-based layer path, allow:["*/**"] rejecting orphan, and forbid:["order/order*.ts"] matching 0-char *.
    const globDir = mkdtempSync(join(tmpdir(), "layout-globs-"));
    try {
      write(globDir, "package.json", JSON.stringify({ name: "@g/app", private: true }));
      write(globDir, "src/ctx/index.ts", "export const x = 1;\n");
      write(globDir, "src/ctx/domain/orphan.ts", "export const x = 1;\n");
      write(globDir, "src/ctx/domain/order/order.ts", "export const x = 1;\n");
      write(globDir, "src/ctx/model/keep/ok.ts", "export const x = 1;\n");
      const globManifest: BoundaryManifest = {
        root: realpathSync.native(globDir),
        manifestPath: "manifest.ts",
        packages: { "@g/app": { folder: ".", external: [], dependsOn: [], contexts: { ctx: { kind: "k", entry: "index.ts", dependsOn: [] } } } },
        layers: {
          core: {
            path: "{domain,model}",
            imports: ["core"],
            external: false,
            workspace: "none",
            upstream: "type",
            nodeBuiltins: false,
            layout: { allow: ["*/**"], forbid: ["order/order*.ts"] }
          }
        },
        kinds: { k: ["core"] }
      };
      const globProblems = checkManifest(globManifest).problems;
      assert.equal(globProblems.length, 2, globProblems.join(" | "));
      assert.ok(globProblems.some((p) => p.includes("src/ctx/domain/orphan.ts")));
      assert.ok(globProblems.some((p) => p.includes("src/ctx/domain/order/order.ts")));
    } finally {
      rmSync(globDir, { recursive: true, force: true });
    }

    // Violations on disk: orphan domain file, flat concept file, reserved concept dir, deep adapter, internal index,
    // loose app/infra files, colocated test in bad location, and colocated test inside absent layer.
    write(dir, "src/pricing/domain/orphan.ts", "export const x = 1;\n");
    write(dir, "src/pricing/domain/rules/flat.ts", "export const x = 1;\n");
    write(dir, "src/pricing/domain/adapters/wire.ts", "export const x = 1;\n");
    write(dir, "src/pricing/domain/rules/adapters/nested/deep.ts", "export const x = 1;\n");
    write(dir, "src/pricing/domain/rules/index.ts", "export const x = 1;\n");
    write(dir, "src/billing/application/loose.ts", "export const x = 1;\n");
    write(dir, "src/billing/infra/loose.ts", "export const x = 1;\n");
    write(dir, "src/pricing/domain/rules/flat.test.ts", "export {};\n");
    write(dir, "src/pricing/infra/bad.test.ts", "export {};\n");

    const diskProblems = checkManifest(clean).problems;
    for (const expected of [
      "src/pricing/domain/orphan.ts",
      "src/pricing/domain/rules/flat.ts",
      "src/pricing/domain/adapters/wire.ts",
      "src/pricing/domain/rules/adapters/nested/deep.ts",
      "src/pricing/domain/rules/index.ts",
      "src/billing/application/loose.ts",
      "src/billing/infra/loose.ts",
      "src/pricing/domain/rules/flat.test.ts",
      "src/pricing/infra/bad.test.ts"
    ]) {
      assert.ok(diskProblems.some((p) => p.includes(expected)), `expected checkManifest problem for ${expected}, got: ${diskProblems.join(" | ")}`);
    }
    assert.ok(diskProblems.some((p) => p.includes("test file src/pricing/infra/bad.test.ts") && p.includes('disallowed by kind "policy"')));
    assert.ok(!diskProblems.some((p) => p.includes("src/kernel/index.ts")));

    // Root context (directory: ".") + PackageRule.forbidInternalIndex + ./packages/app + exact src/index.ts area + index.test.tsx beside index.ts.
    const rootDir = mkdtempSync(join(tmpdir(), "layout-root-"));
    try {
      write(rootDir, "packages/app/package.json", JSON.stringify({ name: "@r/app", private: true }));
      write(rootDir, "packages/app/src/index.ts", "export const e = 1;\n");
      write(rootDir, "packages/app/src/index.test.tsx", "export {};\n");
      write(rootDir, "packages/app/src/kernel/index.ts", "export const k = 1;\n");
      write(rootDir, "packages/app/src/domain/order/services/place.ts", "export const p = 1;\n");
      write(rootDir, "packages/app/src/shell.ts", "export const s = 1;\n");
      const rootManifest: BoundaryManifest = {
        root: realpathSync.native(rootDir),
        manifestPath: "manifest.ts",
        packages: {
          "@r/app": {
            folder: "./packages/app",
            external: [],
            dependsOn: [],
            forbidInternalIndex: true,
            entries: [{ file: "./src/index.ts" }],
            contexts: { main: { kind: "k", directory: ".", forbidInternalIndex: true, dependsOn: [] } },
            areas: {
              kernel: { path: "src/kernel/index.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
              shell: { path: "src/shell.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false }
            }
          }
        },
        layers: {
          domain: { path: "domain", imports: ["domain"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: { allow: ["*/services/*.ts"] } }
        },
        kinds: { k: ["domain"] }
      };
      assert.deepEqual(checkManifest(rootManifest).problems, []);

      // JSON round-trip and mutation resistance for missingBoundaryRules.
      const resolved = defineLint({ boundaries: rootManifest });
      const roundTripped = JSON.parse(JSON.stringify(resolved));
      assert.deepEqual(missingBoundaryRules(roundTripped, rootManifest), []);
      const layoutOv = resolved.overrides?.find((ov) => ov.rules?.["boundary-layout/path"] !== undefined);
      const opt = (layoutOv?.rules?.["boundary-layout/path"] as [string, { spec: { contexts: Array<{ activeLayerLayouts: Array<{ layout: { allow: string[] } }> }> } }])[1];
      opt.spec.contexts[0]!.activeLayerLayouts[0]!.layout.allow.push("**");
      assert.deepEqual(missingBoundaryRules(resolved, rootManifest), ["overrides"]);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // R2 regressions: domain/**/order, ./lib normalization (no /./ in generated lint config),
  // parent area + nested context precedence, file-glob area ownership, cross-extension facade test,
  // inactive {worker,feature-*} wildcard brace layer, Array.isArray(layout), and root overlap spelling.
  const r2Dir = mkdtempSync(join(tmpdir(), "layout-r2-"));
  try {
    write(r2Dir, "package.json", JSON.stringify({ name: "@r2/app", private: true }));
    write(r2Dir, "src/integrations/feed/index.ts", "export const x = 1;\n");
    write(r2Dir, "src/integrations/feed/client/bad.ts", "export const b = 1;\n");
    write(r2Dir, "src/integrations/other.ts", "export const o = 1;\n");
    write(r2Dir, "src/ctx/index.ts", "export const c = 1;\n");
    write(r2Dir, "src/ctx/index.test.tsx", "export {};\n");
    write(r2Dir, "src/ctx/domain/order/order.ts", "export const ord = 1;\n");
    write(r2Dir, "src/ctx/domain/order/required.ts", "export const req = 1;\n");
    write(r2Dir, "src/ctx/domain/order/exempt.ts", "export const ex = 1;\n");
    write(r2Dir, "src/orders/domain/order/order.ts", "export const keep = 1;\n");
    write(r2Dir, "src/ctx/domain/order/index.ts", "export const ix = 1;\n");
    write(r2Dir, "src/ctx/lib/util.ts", "export const u = 1;\n");
    write(r2Dir, "src/ctx/worker/run.ts", "export const w = 1;\n");
    write(r2Dir, "src/orders/domain/item/flat.ts", "export const f = 1;\n");
    write(r2Dir, "src/orders/index.ts", "export const oi = 1;\n");

    const r2Manifest: BoundaryManifest = {
      root: realpathSync.native(r2Dir),
      manifestPath: "manifest.ts",
      packages: {
        "@r2/app": {
          folder: "./.",
          external: [],
          dependsOn: [],
          entries: [{ file: "./src/integrations/other.ts" }],
          contexts: {
            feed: {
              kind: "nested",
              directory: "integrations/feed",
              entry: "index.ts",
              forbidInternalIndex: true,
              layerLayouts: { nestedAll: { allow: ["allowed/**"] } },
              dependsOn: []
            },
            ctx: {
              kind: "mix",
              entry: "./index.ts",
              forbidInternalIndex: true,
              dependsOn: []
            },
            orders: {
              kind: "ord",
              entry: "index.ts",
              layerLayouts: { ordDomain: { allow: ["*/services/*.ts"] } },
              dependsOn: []
            }
          },
          areas: {
            integrations: { path: "src/{integrations,providers}", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            entry: { path: "src/orders/domain/order/order.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            ordersArea: { path: "src/orders", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            exemptGlob: { path: "src/ctx/domain/order/exempt*.{ts,tsx}", imports: [], external: false, workspace: "none", nodeBuiltins: false }
          }
        }
      },
      layers: {
        nestedAll: { path: "./*", imports: ["nestedAll"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false },
        ordDomain: { path: "domain", imports: ["ordDomain"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false },
        infra: { path: "infra", imports: [], external: false, workspace: "none", upstream: "type", nodeBuiltins: true },
        orderLayer: { path: "domain/**/order", imports: ["orderLayer"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: { allow: ["required.ts"] } },
        lib: { path: "./lib", imports: ["lib"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false },
        flat: { path: ".", imports: ["flat", "lib", "orderLayer"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: { allow: ["worker/**", "domain/**", "lib/**"] } },
        mixedBrace: { path: "{worker,feature-*}", imports: [], external: false, workspace: "none", upstream: "type", nodeBuiltins: false }
      },
      kinds: {
        nested: ["nestedAll"],
        mix: ["flat", "lib", "orderLayer"],
        ord: ["ordDomain"]
      }
    };

    // Ensure generated boundary lint config has zero "/./" segments anywhere.
    const r2Lint = boundaryLint(r2Manifest);
    assert.ok(!JSON.stringify(r2Lint.settings).includes("/./"), "boundaryLint settings must not contain /./");
    assert.ok(!JSON.stringify(r2Lint.overrides).includes("/./"), "boundaryLint overrides must not contain /./");

    // Generated absent-layer override for ordDomain must exclude higher-priority file-glob area exemptGlob,
    // AND exemptGlob's own regionOverride must NOT exclude src/ctx/domain/**.
    const ordAbsentOv = r2Lint.overrides.find(
      (ov) => ov.files.includes("src/ctx/domain/**") && JSON.stringify(ov.rules).includes("[context-kind]")
    );
    assert.ok(
      ordAbsentOv?.excludeFiles?.includes("src/ctx/domain/order/exempt*.ts") &&
        ordAbsentOv?.excludeFiles?.includes("src/ctx/domain/order/exempt*.tsx"),
      "absent-layer override must exclude expanded higher-priority file-area globs"
    );
    for (const expanded of ["src/ctx/domain/order/exempt*.ts", "src/ctx/domain/order/exempt*.tsx"]) {
      const exemptRegionOv = r2Lint.overrides.find(
        (ov) => ov.files.includes(expanded) && ov.rules?.["import/no-nodejs-modules"] !== undefined
      );
      assert.ok(
        exemptRegionOv !== undefined && !exemptRegionOv.excludeFiles?.includes("src/ctx/domain/**"),
        `higher-priority file-area regionOverride (${expanded}) must not exclude enclosing absent-layer pattern`
      );
    }

    const r2Problems = checkManifest(r2Manifest).problems;
    assert.ok(r2Problems.some((p) => p.includes("src/integrations/feed/client/bad.ts")), `nested context under brace parent area must still check layout: ${r2Problems.join(" | ")}`);
    assert.ok(r2Problems.some((p) => p.includes("src/ctx/domain/order/order.ts")), `domain/**/order must catch order.ts: ${r2Problems.join(" | ")}`);
    assert.ok(!r2Problems.some((p) => p.includes("src/ctx/domain/order/exempt.ts")), `file-glob area *.{ts,tsx} must own exempt.ts: ${r2Problems.join(" | ")}`);
    assert.ok(r2Problems.some((p) => p.includes("src/orders/domain/order/order.ts")), `unused areas.entry.path must not exempt ordinary source: ${r2Problems.join(" | ")}`);
    assert.ok(r2Problems.some((p) => p.includes("src/orders/domain/item/flat.ts")), `parent dir area must not suppress orders context layout: ${r2Problems.join(" | ")}`);
    assert.ok(!r2Problems.some((p) => p.includes("src/ctx/index.test.tsx")), `index.test.tsx beside index.ts facade must pass flat . layout: ${r2Problems.join(" | ")}`);
    assert.ok(!r2Problems.some((p) => p.includes("src/ctx/worker/run.ts")), `inactive {worker,feature-*} must not gate worker/: ${r2Problems.join(" | ")}`);

    // ./* wildcard layer still gates truly nested infra/ inside extension context.
    write(r2Dir, "src/integrations/feed/client/infra/bad.ts", "export const b = 1;\n");
    const extNestedProblems = checkManifest(r2Manifest).problems;
    assert.ok(extNestedProblems.some((p) => p.includes("src/integrations/feed/client/infra/bad.ts") && p.includes('disallowed by kind "nested"')), extNestedProblems.join(" | "));
    rmSync(join(r2Dir, "src/integrations/feed/client/infra"), { recursive: true, force: true });

    // Bare @scope and (group) paths stay literal (not misclassified as extglobs) while @(orders|billing) is excluded from exact exemptions.
    const specDir = mkdtempSync(join(tmpdir(), "layout-literal-"));
    try {
      write(specDir, "packages/@acme/web/package.json", JSON.stringify({ name: "@acme/web", private: true }));
      write(specDir, "packages/@acme/web/src/index.ts", "export const e = 1;\n");
      write(specDir, "packages/@acme/web/src/index.test.tsx", "export {};\n");
      write(specDir, "packages/@acme/web/src/(auth)/index.ts", "export const a = 1;\n");
      write(specDir, "packages/@acme/web/src/domain/item/services/ok.ts", "export const ok = 1;\n");
      const specManifest: BoundaryManifest = {
        root: realpathSync.native(specDir),
        manifestPath: "manifest.ts",
        packages: {
          "@acme/web": {
            folder: "packages/@acme/web",
            external: [],
            dependsOn: [],
            forbidInternalIndex: true,
            entries: [{ file: "src/index.ts" }],
            contexts: { main: { kind: "k", directory: ".", forbidInternalIndex: true, dependsOn: [] } },
            areas: {
              authIndex: { path: "src/(auth)/index.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
              extglobIndex: { path: "src/@(orders|billing)/index.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
              dirBraceWithTs: { path: "src/v1.{assets,posts}", imports: [], external: false, workspace: "none", nodeBuiltins: false }
            }
          }
        },
        layers: {
          domain: { path: "domain", imports: ["domain"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: { allow: ["*/services/*.ts"] } },
          flat: { path: ".", imports: ["flat", "domain"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: { allow: ["domain/**"] } }
        },
        kinds: { k: ["domain", "flat"] }
      };
      const specProblems = checkManifest(specManifest).problems;
      assert.ok(!specProblems.some((p) => p.includes("(auth)/index.ts")), `(group) exact area must be exempt: ${specProblems.join(" | ")}`);
      assert.ok(!specProblems.some((p) => p.includes("src/index.test.tsx")), `@scope entry index.test.tsx must pass flat . layout: ${specProblems.join(" | ")}`);
      const layoutRule = boundaryLint(specManifest).overrides.find((ov) => ov.rules?.["boundary-layout/path"] !== undefined)?.rules?.["boundary-layout/path"] as [string, { spec: { exemptIndexFiles: string[]; scopeTable: Array<{ pattern: string; file: boolean }> } }];
      assert.ok(!layoutRule[1].spec.exemptIndexFiles.some((f) => f.includes("@(orders|billing)")), "extglob must not enter exemptIndexFiles");
      assert.ok(layoutRule[1].spec.scopeTable.some((s) => !s.file && s.pattern.endsWith("v1.{assets,posts}")), "src/v1.{assets,posts} must stay a directory area");
    } finally {
      rmSync(specDir, { recursive: true, force: true });
    }

    // Isolated domain/**/order [layout] check (no ordDomain absent-layer conflict) + brace-order invariance.
    const isoDir = mkdtempSync(join(tmpdir(), "layout-iso-"));
    try {
      write(isoDir, "package.json", JSON.stringify({ name: "@iso/app", private: true }));
      write(isoDir, "src/ctx/index.ts", "export const i = 1;\n");
      write(isoDir, "src/ctx/domain/order/order.ts", "export const bad = 1;\n");
      write(isoDir, "src/ctx/domain/order/required.ts", "export const ok = 1;\n");
      write(isoDir, "src/ctx/extra/index.ts", "export const ex = 1;\n");
      write(isoDir, "src/ctx/extra/index.test.tsx", "export {};\n");
      for (const layerPath of ["{domain,domain/**/order}", "{domain/**/order,domain}"]) {
        const isoManifest: BoundaryManifest = {
          root: realpathSync.native(isoDir),
          manifestPath: "manifest.ts",
          packages: {
            "@iso/app": {
              folder: ".",
              external: [],
              dependsOn: [],
              entries: [{ file: "src/ctx/extra/index.ts" }],
              contexts: { ctx: { kind: "k", entry: "index.ts", dependsOn: [] } }
            }
          },
          layers: {
            orderLayer: { path: layerPath, imports: [], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: { allow: ["required.ts"] } },
            flat: { path: ".", imports: [], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: { allow: ["domain/**"] } }
          },
          kinds: { k: ["orderLayer", "flat"] }
        };
        const isoProblems = checkManifest(isoManifest).problems;
        assert.equal(isoProblems.length, 1, `${layerPath}: ${isoProblems.join(" | ")}`);
        assert.ok(isoProblems[0]!.includes("[layout]") && isoProblems[0]!.includes("ctx/orderLayer") && isoProblems[0]!.includes("src/ctx/domain/order/order.ts"), isoProblems[0]);
      }
    } finally {
      rmSync(isoDir, { recursive: true, force: true });
    }

    // Array layout error message and root-context overlap normalization (./worker vs worker).
    const arrayProblems = checkManifest({
      ...r2Manifest,
      layers: {
        ...r2Manifest.layers,
        orderLayer: { ...r2Manifest.layers.orderLayer!, layout: [] as unknown as { allow: string[] } }
      }
    }).problems;
    assert.ok(arrayProblems.some((p) => p.includes("layout must be an object")), arrayProblems.join(" | "));

    const overlapDir = mkdtempSync(join(tmpdir(), "layout-overlap-"));
    try {
      write(overlapDir, "package.json", JSON.stringify({ name: "@ov/app", private: true }));
      write(overlapDir, "src/worker/a.ts", "export const a = 1;\n");
      const overlapManifest: BoundaryManifest = {
        root: realpathSync.native(overlapDir),
        manifestPath: "manifest.ts",
        packages: {
          "@ov/app": {
            folder: ".",
            external: [],
            dependsOn: [],
            contexts: { main: { kind: "k", directory: ".", dependsOn: [] } },
            areas: { worker: { path: "src/worker", imports: [], external: false, workspace: "none", nodeBuiltins: false } }
          }
        },
        layers: {
          active: { path: "./worker", imports: [], external: false, workspace: "none", upstream: "type", nodeBuiltins: false },
          inactive: { path: "worker", imports: [], external: false, workspace: "none", upstream: "type", nodeBuiltins: false }
        },
        kinds: { k: ["active"] }
      };
      assert.ok(checkManifest(overlapManifest).problems.some((p) => p.includes("cannot share the package with areas")));
    } finally {
      rmSync(overlapDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(r2Dir, { recursive: true, force: true });
  }

  console.log("ok    boundaries: layout & path-aliased absentLayers checkManifest checks passed");
}

async function testLintCoReportingAndPreGeneratedConfig(fixtureRoot: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "layout-lint-"));
  const linkTarget = mkdtempSync(join(tmpdir(), "layout-sym-"));
  try {
    symlinkSync(join(fixtureRoot, "node_modules"), join(dir, "node_modules"));
    write(dir, "package.json", JSON.stringify({ name: "@layout/app", private: true, type: "module", dependencies: { "fake-schema": "1.0.0" } }));
    write(dir, "tsconfig.json", JSON.stringify({ compilerOptions: { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true } }));
    write(dir, "manifest.ts", LAYOUT_MANIFEST_FILE);
    write(
      dir,
      "vite.config.ts",
      'import { defineLint } from "@perfectpan/lint-config/vite-plus";\nimport { manifest } from "./manifest.ts";\nexport default { lint: defineLint({ boundaries: manifest }) };\n'
    );
    write(dir, "src/kernel/index.ts", "export const k = 1;\n");
    write(dir, "src/app/main.ts", "export const m = 1;\n");
    write(dir, "src/billing/index.ts", "export { a } from './domain/ledger/aggregates/book.js';\n");
    write(dir, "src/billing/domain/ledger/aggregates/book.ts", "export const a = 1;\n");
    write(dir, "src/billing/application/ports.ts", "export const p = 1;\n");
    write(dir, "src/billing/infra/repository/store.ts", "export const s = 1;\n");
    write(dir, "src/pricing/index.ts", "export { r } from './domain/rules/services/quote.js';\n");
    write(dir, "src/pricing/domain/rules/services/quote.ts", "export const r = 1;\n");
    write(dir, "src/pricing/domain/rules/adapters/wire.ts", "export const w = 1;\n");
    write(dir, "src/pricing/lib/decode.ts", "export const d = 1;\n");
    write(dir, "src/storage/index.ts", "export { st } from './infra/file.js';\n");
    write(dir, "src/storage/infra/file.ts", "export const st = 1;\n");
    write(dir, "src/storage/lib/fmt.ts", "export const f = 1;\n");
    write(dir, "src/integrations/feed/index.ts", "export { fd } from './client/http.js';\n");
    write(dir, "src/integrations/feed/client/http.ts", "export const fd = 1;\n");

    // Write a frozen pre-generated config BEFORE creating laterFile, then run vp lint directly against that frozen config.
    const preGenerated = makeLayoutManifest(dir);
    const resolvedLint = defineLint({ boundaries: preGenerated });
    assert.deepEqual(missingBoundaryRules(resolvedLint, preGenerated), []);
    const dynamicViteCfg = 'import { defineLint } from "@perfectpan/lint-config/vite-plus";\nimport { manifest } from "./manifest.ts";\nexport default { lint: defineLint({ boundaries: manifest }) };\n';
    write(
      dir,
      "vite.config.ts",
      `export default ${JSON.stringify({ lint: { ...resolvedLint, options: { ...resolvedLint.options, typeAware: false, typeCheck: false } } })};\n`
    );

    const laterFile = "src/pricing/domain/new-concept/flat-after-gen.ts";
    write(dir, laterFile, "export const now = () => new Date();\n");
    const lintRes = spawnSync(
      join(fixtureRoot, "node_modules/.bin/vp"),
      ["lint", "--format", "json", laterFile],
      { cwd: dir, encoding: "utf8" }
    );
    const jsonStart = lintRes.stdout.indexOf("{");
    assert.ok(jsonStart >= 0, `vp lint returned no JSON (status=${lintRes.status}, stdout=${lintRes.stdout}, stderr=${lintRes.stderr})`);
    const report = JSON.parse(lintRes.stdout.slice(jsonStart));
    const messages = report.diagnostics.map((d: { code?: string; message: string }) => `${d.code ?? ""}: ${d.message}`);
    assert.ok(messages.some((m: string) => m.includes("boundary-layout(path)") && m.includes("[layout]")), `missing [layout] (status=${lintRes.status}, files=${report.number_of_files}, stderr=${lintRes.stderr}): ${messages.join(" | ")}`);
    assert.ok(messages.some((m: string) => m.includes("[no-new-date]")), `missing [no-new-date]: ${messages.join(" | ")}`);
    rmSync(join(dir, "src/pricing/domain/new-concept"), { recursive: true, force: true });
    write(dir, "vite.config.ts", dynamicViteCfg);

    // Symlinked directory inside the workspace still triggers [layout] via logical path resolution.
    write(linkTarget, "bad.ts", "export const bad = 1;\n");
    symlinkSync(linkTarget, join(dir, "src/pricing/domain/linked"));
    const symLintRes = spawnSync(
      join(fixtureRoot, "node_modules/.bin/vp"),
      ["lint", "--format", "json", "src/pricing/domain/linked/bad.ts"],
      { cwd: dir, encoding: "utf8" }
    );
    const symStart = symLintRes.stdout.indexOf("{");
    assert.ok(symStart >= 0, symLintRes.stdout + symLintRes.stderr);
    const symReport = JSON.parse(symLintRes.stdout.slice(symStart));
    assert.ok(
      symReport.diagnostics.some((d: { code?: string; message: string }) => d.code === "boundary-layout(path)" && d.message.includes("[layout]")),
      "symlinked workspace directory must still report [layout]"
    );
    rmSync(join(dir, "src/pricing/domain/linked"));

    // Verify /var root + /private/var filename + inner workspace symlink preserves package-relative layout checking.
    if (dir.startsWith("/var/") || realpathSync.native(dir).startsWith("/private/var/")) {
      const logicalRoot = realpathSync.native(dir).replace(/^\/private\/var\//, "/var/");
      const symTarget = mkdtempSync(join(tmpdir(), "layout-inner-sym-"));
      try {
        write(symTarget, "bad.ts", "export const b = 1;\n");
        symlinkSync(symTarget, join(dir, "src/pricing/domain/inner-link"));
        const pluginSpec: string = "../../../boundaries/lint/layout-plugin.js";
        const { default: layoutPlugin } = (await import(pluginSpec)) as {
          default: {
            rules: {
              path: {
                create(ctx: {
                  options: unknown[];
                  filename: string;
                  report(d: { message: string }): void;
                }): { Program?(node: unknown): void };
              };
            };
          };
        };
        const realSpec = boundaryLint(makeLayoutManifest(logicalRoot)).overrides.find(
          (ov) => ov.rules?.["boundary-layout/path"] !== undefined
        )?.rules?.["boundary-layout/path"] as [string, { root: string; spec: Record<string, unknown> }];
        const reported: string[] = [];
        const visitor = layoutPlugin.rules.path.create({
          options: [{ root: logicalRoot, spec: realSpec[1].spec }],
          filename: join(realpathSync.native(dir), "src/pricing/domain/inner-link/bad.ts"),
          report: ({ message }: { message: string }) => reported.push(message)
        });
        visitor.Program?.({});
        assert.ok(reported.some((m) => m.includes("[layout]")), "mixed /var root + /private/var filename + inner symlink must report [layout]");
        // Reverse direction: /private/var root + /var filename + inner symlink.
        const realRoot = realpathSync.native(dir);
        const revReported: string[] = [];
        const revSpec = boundaryLint(makeLayoutManifest(realRoot)).overrides.find(
          (ov) => ov.rules?.["boundary-layout/path"] !== undefined
        )?.rules?.["boundary-layout/path"] as [string, { root: string; spec: Record<string, unknown> }];
        const revVisitor = layoutPlugin.rules.path.create({
          options: [{ root: realRoot, spec: revSpec[1].spec }],
          filename: join(logicalRoot, "src/pricing/domain/inner-link/bad.ts"),
          report: ({ message }: { message: string }) => revReported.push(message)
        });
        revVisitor.Program?.({});
        assert.ok(revReported.some((m) => m.includes("[layout]")), "reverse /private/var root + /var filename + inner symlink must report [layout]");
        // Reverse direction with an inner symlink pointing back to the workspace root itself.
        symlinkSync(realRoot, join(dir, "src/pricing/domain/workspace"));
        const selfReported: string[] = [];
        const selfVisitor = layoutPlugin.rules.path.create({
          options: [{ root: realRoot, spec: revSpec[1].spec }],
          filename: join(logicalRoot, "src/pricing/domain/workspace/outside.ts"),
          report: ({ message }: { message: string }) => selfReported.push(message)
        });
        selfVisitor.Program?.({});
        assert.ok(
          selfReported.some((m) => m.includes("[layout]")),
          "reverse /private/var root + /var filename + inner symlink to root must report [layout]"
        );
        rmSync(join(dir, "src/pricing/domain/workspace"));
        rmSync(join(dir, "src/pricing/domain/inner-link"));
      } finally {
        rmSync(symTarget, { recursive: true, force: true });
      }
    }

    const runner = createCaseRunner({ root: dir });
    try {
      const cases = [
        allowed("valid business aggregate", ".", fresh("src/billing/domain/ledger/aggregates/book.ts"), "export const ok = 1;\n"),
        allowed("valid technical infra imports lib", ".", fresh("src/storage/infra/file.ts"), 'import { f } from "../lib/fmt.js";\nexport const ok = f;\n'),
        allowed("valid policy adapter", ".", fresh("src/pricing/domain/rules/adapters/wire.ts"), 'import { decode } from "../../../lib/decode.js";\nexport const ok = decode;\n'),
        allowed("valid policy lib/decode.ts", ".", "src/pricing/lib/decode.ts", "export const extra = 1;\n"),
        rejects("policy rejects infra with physical path name", ".", fresh("src/pricing/infra/bad.ts"), "export const x = 1;\n", "context-kind"),
        rejects("extension rejects nested infra", ".", fresh("src/integrations/feed/infra/bad.ts"), "export const x = 1;\n", "context-kind"),
        rejects("policy rejects aggregates subdir", ".", fresh("src/pricing/domain/rules/aggregates/bad.ts"), "export const x = 1;\n", "layout"),
        rejects("policy rejects extra lib file", ".", fresh("src/pricing/lib/other.ts"), "export const x = 1;\n", "layout"),
        rejects("co-reports [layout] and [no-new-date] on flat domain file", ".", fresh("src/pricing/domain/rules/flat.ts"), "export const t = new Date();\n", "layout", "no-new-date"),
        rejects("rejects reserved adapters at concept root", ".", fresh("src/pricing/domain/adapters/x.ts"), "export const x = 1;\n", "layout"),
        rejects("rejects nested adapter depth", ".", fresh("src/pricing/domain/rules/adapters/nested/x.ts"), "export const x = 1;\n", "layout"),
        rejects("rejects internal index.ts barrel", ".", "src/pricing/domain/rules/index.ts", "export {};\n", "layout"),
        rejects("rejects loose application file", ".", fresh("src/billing/application/loose.ts"), "export const x = 1;\n", "layout"),
        rejects("rejects loose infra file", ".", fresh("src/billing/infra/loose.ts"), "export const x = 1;\n", "layout")
      ];
      const results = await runner.run(cases);
      const failed = results.filter((r) => !r.passed);
      assert.equal(
        failed.length,
        0,
        failed.map((f) => `${f.case.name}: expected [${f.case.expected.join(", ")}], got [${f.reported.join(", ")}] (${f.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")})`).join("\n")
      );
      console.log(`ok    boundaries: all ${results.length} layout & path-alias lint cases passed via createCaseRunner`);
    } finally {
      runner.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(linkTarget, { recursive: true, force: true });
  }
}

async function testR4OwnershipAndOverrideRegressions(fixtureRoot: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "layout-r4-"));
  try {
    symlinkSync(join(fixtureRoot, "node_modules"), join(dir, "node_modules"));
    write(dir, "package.json", JSON.stringify({ name: "@r4/app", private: true, type: "module" }));
    write(dir, "tsconfig.json", JSON.stringify({ compilerOptions: { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true } }));
    write(dir, "src/ctx/index.ts", "export const i = 1;\n");
    write(dir, "src/ctx/domain/allow.ts", "export const a = 1;\n");
    write(dir, "src/ctx/domain/nested/bad.ts", "export const n = 1;\n");
    write(dir, "src/ctx/outside/index.ts", "export const o = 1;\n");
    write(dir, "src/routes/{$lang}/index.ts", "export const r = 1;\n");
    write(dir, "src/ctx/infra/entry.ts", "export const e = 1;\n");
    write(dir, "src/ctx/infra/entry.test.tsx", "export {};\n");
    write(dir, "src/ctx/infra/special.ts", "export const s = 1;\n");
    write(dir, "src/ctx/infra/special.test.tsx", "export {};\n");
    write(dir, "src/ctx/infra/bad.test.tsx", "export {};\n");
    write(dir, "src/ctx/infra/bad.ts", "export const bad = 1;\n");
    write(dir, "src/ctx/infra/ashell.ts", "const fn = () => 1;\nexport const a = fn();\n");
    write(dir, "src/ctx/infra/bshell.ts", "const fn = () => 1;\nexport const b = fn();\n");
    write(dir, "src/ctx/infra/red.ts", "export const red = 1;\n");

    const r4Manifest: BoundaryManifest = {
      root: realpathSync.native(dir),
      manifestPath: "manifest.ts",
      packages: {
        "@r4/app": {
          folder: ".",
          external: [],
          dependsOn: [],
          entries: [{ file: "src/ctx/infra/entry.ts" }],
          contexts: {
            ctx: {
              kind: "policy",
              entry: "index.ts",
              forbidInternalIndex: true,
              dependsOn: []
            }
          },
          areas: {
            nested: { path: "src/ctx/domain/nested", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            outside: { path: "src/*/outside", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            routeIndex: { path: "src/routes/{$lang}/index.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            special: { path: "src/ctx/infra/special.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            shellArea: { path: "src/ctx/infra/[ab]shell.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            colorArea: { path: "src/ctx/infra/@(red|blue).ts", imports: [], external: false, workspace: "none", nodeBuiltins: false }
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
          nodeBuiltins: false,
          layout: { allow: ["allow.ts"] }
        },
        infra: {
          path: "infra",
          imports: [],
          external: false,
          workspace: "none",
          upstream: "value",
          nodeBuiltins: true
        }
      },
      kinds: {
        policy: ["domain"]
      },
      syntax: [
        {
          tag: "area-call",
          message: "no call in shellArea",
          selectors: ["CallExpression"],
          in: { areas: ["shellArea"] }
        }
      ]
    };

    const problems = checkManifest(r4Manifest).problems;
    assert.ok(problems.some((p) => p.includes("src/ctx/domain/nested/bad.ts") && p.includes("[layout]")), `nested dir area must not suppress domain layout: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("src/ctx/outside/index.ts")), `glob area src/*/outside must not inherit context barrel ban: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("src/routes/{$lang}/index.ts")), `literal brace dir exact index area must be exempt: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("src/ctx/infra/entry.test.tsx")), `entry.test.tsx must inherit entry owner under absent infra: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("src/ctx/infra/special.test.tsx")), `special.test.tsx must inherit exact area owner under absent infra: ${problems.join(" | ")}`);
    assert.ok(problems.some((p) => p.includes("src/ctx/infra/bad.test.tsx") && p.includes("disallowed by kind")), `ordinary bad.test.tsx must still fail absent infra: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("ashell.ts") || p.includes("bshell.ts") || p.includes("red.ts")), `area files must pass checkManifest: ${problems.join(" | ")}`);
    assert.ok(problems.some((p) => p.includes("src/ctx/infra/bad.ts") && p.includes("disallowed by kind")), `ordinary bad.ts must still fail absent infra: ${problems.join(" | ")}`);

    const resolvedLint = defineLint({ boundaries: r4Manifest });
    write(
      dir,
      "vite.config.ts",
      `export default ${JSON.stringify({ lint: { ...resolvedLint, options: { ...resolvedLint.options, typeAware: false, typeCheck: false } } })};\n`
    );
    const lintFiles = [
      "src/ctx/domain/nested/bad.ts",
      "src/ctx/outside/index.ts",
      "src/routes/{$lang}/index.ts",
      "src/ctx/infra/ashell.ts",
      "src/ctx/infra/bshell.ts",
      "src/ctx/infra/red.ts",
      "src/ctx/infra/bad.ts"
    ];
    const lintRes = spawnSync(
      join(fixtureRoot, "node_modules/.bin/vp"),
      ["lint", "--format", "json", ...lintFiles],
      { cwd: dir, encoding: "utf8" }
    );
    const jsonStart = lintRes.stdout.indexOf("{");
    assert.ok(jsonStart >= 0, `vp lint returned no JSON: ${lintRes.stdout}${lintRes.stderr}`);
    const report = JSON.parse(lintRes.stdout.slice(jsonStart)) as {
      diagnostics: Array<{ filename?: string; code?: string; message: string }>;
    };
    const msgsFor = (suffix: string) =>
      report.diagnostics
        .filter((d) => (d.filename ?? "").endsWith(suffix))
        .map((d) => `${d.code ?? ""}: ${d.message}`);
    assert.ok(msgsFor("src/ctx/domain/nested/bad.ts").some((m) => m.includes("[layout]")), `expected [layout] on nested/bad.ts, got: ${msgsFor("src/ctx/domain/nested/bad.ts").join(" | ")}`);
    assert.deepEqual(msgsFor("src/ctx/outside/index.ts"), [], "src/ctx/outside/index.ts must not fail [layout]");
    assert.deepEqual(msgsFor("src/routes/{$lang}/index.ts"), [], "src/routes/{$lang}/index.ts must not fail [layout]");
    for (const shell of ["src/ctx/infra/ashell.ts", "src/ctx/infra/bshell.ts"]) {
      const msgs = msgsFor(shell);
      assert.ok(msgs.some((m) => m.includes("[area-call]")), `expected [area-call] on ${shell}, got: ${msgs.join(" | ")}`);
      assert.ok(!msgs.some((m) => m.includes("[context-kind]")), `unexpected [context-kind] on ${shell}, got: ${msgs.join(" | ")}`);
    }
    assert.ok(!msgsFor("src/ctx/infra/red.ts").some((m) => m.includes("[context-kind]")), `unexpected [context-kind] on red.ts, got: ${msgsFor("src/ctx/infra/red.ts").join(" | ")}`);
    assert.ok(msgsFor("src/ctx/infra/bad.ts").some((m) => m.includes("[context-kind]")), `expected [context-kind] on bad.ts, got: ${msgsFor("src/ctx/infra/bad.ts").join(" | ")}`);

    // Literal brace dir exact index area must stay exempt even when package-level forbidInternalIndex is true.
    const pkgLevelManifest: BoundaryManifest = {
      ...r4Manifest,
      packages: {
        "@r4/app": {
          ...r4Manifest.packages["@r4/app"]!,
          forbidInternalIndex: true
        }
      }
    };
    assert.ok(
      !checkManifest(pkgLevelManifest).problems.some((p) => p.includes("src/routes/{$lang}/index.ts")),
      "literal brace dir exact index area must stay exempt under package-level forbidInternalIndex"
    );
    const pkgResolvedLint = defineLint({ boundaries: pkgLevelManifest });
    write(
      dir,
      "vite.config.ts",
      `export default ${JSON.stringify({ lint: { ...pkgResolvedLint, options: { ...pkgResolvedLint.options, typeAware: false, typeCheck: false } } })};\n`
    );
    const routeRes = spawnSync(
      join(fixtureRoot, "node_modules/.bin/vp"),
      ["lint", "--format", "json", "src/routes/{$lang}/index.ts"],
      { cwd: dir, encoding: "utf8" }
    );
    const routeStart = routeRes.stdout.indexOf("{");
    assert.ok(routeStart >= 0, `vp lint returned no JSON: ${routeRes.stdout}${routeRes.stderr}`);
    const routeReport = JSON.parse(routeRes.stdout.slice(routeStart)) as {
      diagnostics: Array<{ filename?: string; code?: string; message: string }>;
    };
    assert.deepEqual(
      routeReport.diagnostics.filter((d) => (d.filename ?? "").endsWith("src/routes/{$lang}/index.ts")),
      [],
      "src/routes/{$lang}/index.ts must pass vp lint under package-level forbidInternalIndex"
    );
    console.log("ok    boundaries: R4 ownership, extglob, char-class, literal-brace, and test-owner checks passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function testR5GlobParityRegressions(fixtureRoot: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "layout-r5-"));
  try {
    symlinkSync(join(fixtureRoot, "node_modules"), join(dir, "node_modules"));
    write(dir, "package.json", JSON.stringify({ name: "@r5/app", private: true, type: "module" }));
    write(dir, "tsconfig.json", JSON.stringify({ compilerOptions: { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true } }));
    const callSrc = "const fn = () => 1;\nexport const v = fn();\n";
    write(dir, "src/ctx/index.ts", "export const i = 1;\n");
    write(dir, "src/ctx/infra/ashell.ts", callSrc);
    write(dir, "src/ctx/infra/ashell.test.tsx", "export {};\n");
    write(dir, "src/ctx/infra/bshell.ts", callSrc);
    write(dir, "src/ctx/infra/bshell.test.tsx", "export {};\n");
    write(dir, "src/ctx/infra/v1.ts", "export const v1 = 1;\n");
    write(dir, "src/ctx/v01/keep.ts", "export const k01 = 1;\n");
    write(dir, "src/ctx/v01/bad.ts", "export const b01 = 1;\n");
    write(dir, "src/ctx/domain/ashell.ts", callSrc);
    write(dir, "src/ctx/domain/bshell.ts", callSrc);
    write(dir, "src/ctx/legacy/old.ts", "export const old = 1;\n");
    write(dir, "src/web/foo.special.ts", callSrc);
    write(dir, "src/ctx/infra/neg.ts", callSrc);
    write(dir, "src/ctx/infra/{$lang}/index.ts", callSrc);
    write(dir, "src/ctx/infra/{$lang}/index.tsx", callSrc);
    write(dir, "src/ctx/domain/[id]/index.ts", "export const id = 1;\n");
    write(dir, "src/ctx/infra/{{name}}/nested.ts", callSrc);
    write(dir, "src/ctx/infra/{name}/nested.ts", "export const wrong = 1;\n");
    write(dir, "src/ctx/infra/empty{}/br.ts", callSrc);
    write(dir, "src/ctx/infra/empty/br.ts", "export const wrong = 1;\n");
    write(dir, "src/ctx/infra/lemon,lime.ts", callSrc);
    write(dir, "src/ctx/infra/lemon.ts", "export const wrong = 1;\n");
    write(dir, "src/ctx/infra/orange.ts", callSrc);
    write(dir, "src/ctx/v1/keep.ts", "export const k = 1;\n");
    write(dir, "src/ctx/v1/bad.ts", "export const b = 1;\n");

    const r5Manifest: BoundaryManifest = {
      root: realpathSync.native(dir),
      manifestPath: "manifest.ts",
      packages: {
        "@r5/app": {
          folder: ".",
          external: [],
          dependsOn: [],
          entries: [{ file: "src/ctx/infra/ashell.ts" }],
          contexts: {
            ctx: {
              kind: "policy",
              entry: "index.ts",
              forbidInternalIndex: true,
              dependsOn: []
            }
          },
          areas: {
            entryCollision: { path: "src/ctx/infra/[ab]shell.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            vRangeFile: { path: "src/ctx/infra/v{1..3}.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            domainShell: { path: "src/ctx/domain/[ab]shell.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            appsExt: { path: "src/@(web|cli)", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            negShell: { path: "src/ctx/infra/[!z]neg.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            langIndex: { path: "src/ctx/infra/{$lang}/index.{ts,tsx}", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            bracketIndex: { path: "src/ctx/domain/[id]/index.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            doubleBrace: { path: "src/ctx/infra/{{name}}/nested.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            emptyBrace: { path: "src/ctx/infra/empty{}/br.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            commaExtglob: { path: "src/ctx/infra/@(lemon,lime|cherry).ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            nestedExtglob: { path: "src/ctx/infra/@(pink|@(orange|green)).ts", imports: [], external: false, workspace: "none", nodeBuiltins: false }
          }
        }
      },
      layers: {
        domain: { path: "domain", imports: ["domain"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: { allow: ["*/keep.ts", "*shell.ts"] } },
        versioned: { path: "v{1..3}", imports: ["versioned"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: { allow: ["keep.ts"] } },
        paddedVersioned: { path: "v{01..03}", imports: ["paddedVersioned"], external: false, workspace: "none", upstream: "type", nodeBuiltins: false, layout: { allow: ["keep.ts"] } },
        legacyExt: { path: "@(legacy|old-infra)", imports: [], external: false, workspace: "none", upstream: "value", nodeBuiltins: true },
        infra: { path: "infra", imports: [], external: false, workspace: "none", upstream: "value", nodeBuiltins: true }
      },
      kinds: { policy: ["domain", "versioned", "paddedVersioned"] },
      syntax: [
        {
          tag: "area-call",
          message: "no call in area",
          selectors: ["CallExpression"],
          in: { areas: ["entryCollision", "langIndex", "doubleBrace", "emptyBrace", "commaExtglob", "nestedExtglob"] }
        },
        {
          tag: "global-call",
          message: "no global call except ashell",
          selectors: ["CallExpression"],
          in: { files: ["src/ctx/domain/[ab]shell.ts"], except: ["src/ctx/domain/ashell.ts"] }
        },
        {
          tag: "special-call",
          message: "no call in special file",
          selectors: ["CallExpression"],
          in: { files: ["**/*.special.ts"] }
        }
      ]
    };

    const problems = checkManifest(r5Manifest).problems;
    assert.ok(!problems.some((p) => p.includes("ashell.test.tsx")), `ashell.test.tsx beside entry ashell.ts must pass: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("bshell.test.tsx")), `bshell.test.tsx beside glob-owned bshell.ts must pass: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("src/ctx/infra/v1.ts")), `v1.ts under v{1..3}.ts file area must pass: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("src/ctx/v01/keep.ts")), `v01/keep.ts must pass v{01..03}: ${problems.join(" | ")}`);
    assert.ok(problems.some((p) => p.includes("src/ctx/v01/bad.ts") && p.includes("[layout]")), `v01/bad.ts must fail v{01..03}: ${problems.join(" | ")}`);
    assert.ok(problems.some((p) => p.includes("src/ctx/legacy/old.ts") && p.includes("disallowed by kind")), `legacy/old.ts must fail disabled @(legacy|old-infra): ${problems.join(" | ")}`);
    assert.ok(problems.some((p) => p.includes("src/ctx/domain/[id]/index.ts") && p.includes("[layout]")), `literal [id]/index.ts must not bypass context barrel ban: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("lemon,lime.ts")), `lemon,lime.ts must pass comma extglob: ${problems.join(" | ")}`);
    assert.ok(problems.some((p) => p.includes("lemon.ts") && p.includes("disallowed by kind")), `lemon.ts must fail absent infra: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("orange.ts")), `orange.ts must pass nested extglob: ${problems.join(" | ")}`);
    assert.ok(!problems.some((p) => p.includes("src/ctx/v1/keep.ts")), `v1/keep.ts must pass v{1..3} layout: ${problems.join(" | ")}`);
    assert.ok(problems.some((p) => p.includes("src/ctx/v1/bad.ts") && p.includes("[layout]")), `v1/bad.ts must fail v{1..3} layout: ${problems.join(" | ")}`);

    // Verify [!z]shell.ts separately below without overlapping entryCollision on bshell.ts.
    const resolved = defineLint({ boundaries: r5Manifest });
    write(
      dir,
      "vite.config.ts",
      `export default ${JSON.stringify({ lint: { ...resolved, options: { ...resolved.options, typeAware: false, typeCheck: false } } })};\n`
    );
    const lintFiles = [
      "src/ctx/infra/ashell.ts",
      "src/ctx/infra/bshell.ts",
      "src/ctx/infra/v1.ts",
      "src/ctx/v01/keep.ts",
      "src/ctx/v01/bad.ts",
      "src/ctx/domain/ashell.ts",
      "src/ctx/domain/bshell.ts",
      "src/ctx/legacy/old.ts",
      "src/web/foo.special.ts",
      "src/ctx/infra/{$lang}/index.ts",
      "src/ctx/infra/{$lang}/index.tsx",
      "src/ctx/domain/[id]/index.ts",
      "src/ctx/infra/{{name}}/nested.ts",
      "src/ctx/infra/{name}/nested.ts",
      "src/ctx/infra/empty{}/br.ts",
      "src/ctx/infra/empty/br.ts",
      "src/ctx/infra/lemon,lime.ts",
      "src/ctx/infra/lemon.ts",
      "src/ctx/infra/orange.ts",
      "src/ctx/v1/keep.ts",
      "src/ctx/v1/bad.ts"
    ];
    const lintRes = spawnSync(join(fixtureRoot, "node_modules/.bin/vp"), ["lint", "--format", "json", ...lintFiles], {
      cwd: dir,
      encoding: "utf8"
    });
    const jsonStart = lintRes.stdout.indexOf("{");
    assert.ok(jsonStart >= 0, `vp lint returned no JSON: ${lintRes.stdout}${lintRes.stderr}`);
    const report = JSON.parse(lintRes.stdout.slice(jsonStart)) as {
      diagnostics: Array<{ filename?: string; code?: string; message: string }>;
    };
    const msgsFor = (suffix: string) =>
      report.diagnostics.filter((d) => (d.filename ?? "").endsWith(suffix)).map((d) => `${d.code ?? ""}: ${d.message}`);

    assert.ok(!msgsFor("src/ctx/infra/ashell.ts").some((m) => m.includes("[area-call]")), `entry ashell.ts must keep entry rules, got: ${msgsFor("src/ctx/infra/ashell.ts").join(" | ")}`);
    for (const areaCallFile of [
      "src/ctx/infra/bshell.ts",
      "src/ctx/infra/{$lang}/index.ts",
      "src/ctx/infra/{$lang}/index.tsx",
      "src/ctx/infra/{{name}}/nested.ts",
      "src/ctx/infra/empty{}/br.ts",
      "src/ctx/infra/lemon,lime.ts",
      "src/ctx/infra/orange.ts"
    ]) {
      assert.ok(msgsFor(areaCallFile).some((m) => m.includes("[area-call]")), `expected [area-call] on ${areaCallFile}, got: ${msgsFor(areaCallFile).join(" | ")}`);
      assert.ok(!msgsFor(areaCallFile).some((m) => m.includes("[context-kind]")), `unexpected [context-kind] on ${areaCallFile}, got: ${msgsFor(areaCallFile).join(" | ")}`);
    }
    for (const absentFile of [
      "src/ctx/infra/{name}/nested.ts",
      "src/ctx/infra/empty/br.ts",
      "src/ctx/infra/lemon.ts"
    ]) {
      assert.ok(msgsFor(absentFile).some((m) => m.includes("[context-kind]")), `expected [context-kind] on ${absentFile}, got: ${msgsFor(absentFile).join(" | ")}`);
    }
    assert.ok(msgsFor("src/ctx/domain/[id]/index.ts").some((m) => m.includes("[layout]")), `expected [layout] on [id]/index.ts, got: ${msgsFor("src/ctx/domain/[id]/index.ts").join(" | ")}`);
    assert.deepEqual(msgsFor("src/ctx/v1/keep.ts"), [], "v1/keep.ts must pass vp lint under v{1..3}");
    assert.ok(msgsFor("src/ctx/v1/bad.ts").some((m) => m.includes("[layout]")), `expected [layout] on v1/bad.ts, got: ${msgsFor("src/ctx/v1/bad.ts").join(" | ")}`);
    assert.deepEqual(msgsFor("src/ctx/infra/v1.ts"), [], "v1.ts under v{1..3}.ts must pass vp lint");
    assert.deepEqual(msgsFor("src/ctx/v01/keep.ts"), [], "v01/keep.ts must pass vp lint under v{01..03}");
    assert.ok(msgsFor("src/ctx/v01/bad.ts").some((m) => m.includes("[layout]")), `expected [layout] on v01/bad.ts, got: ${msgsFor("src/ctx/v01/bad.ts").join(" | ")}`);
    assert.ok(!msgsFor("src/ctx/domain/ashell.ts").some((m) => m.includes("[global-call]")), `excepted domain/ashell.ts must not report [global-call], got: ${msgsFor("src/ctx/domain/ashell.ts").join(" | ")}`);
    assert.ok(msgsFor("src/ctx/domain/bshell.ts").some((m) => m.includes("[global-call]")), `sibling domain/bshell.ts must report [global-call], got: ${msgsFor("src/ctx/domain/bshell.ts").join(" | ")}`);
    assert.ok(msgsFor("src/ctx/legacy/old.ts").some((m) => m.includes("[context-kind]")), `disabled @(legacy|old-infra) must report [context-kind], got: ${msgsFor("src/ctx/legacy/old.ts").join(" | ")}`);
    assert.ok(msgsFor("src/web/foo.special.ts").some((m) => m.includes("[special-call]")), `directory @(web|cli) + **/*.special.ts must report [special-call], got: ${msgsFor("src/web/foo.special.ts").join(" | ")}`);

    // Dedicated [!z]shell.ts check (without overlapping entry ashell.ts).
    const negOnlyManifest: BoundaryManifest = {
      ...r5Manifest,
      packages: {
        "@r5/app": {
          ...r5Manifest.packages["@r5/app"]!,
          entries: [],
          areas: { negOnly: { path: "src/ctx/infra/[!z]shell.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false } }
        }
      },
      syntax: [{ tag: "area-call", message: "no call in area", selectors: ["CallExpression"], in: { areas: ["negOnly"] } }]
    };
    const negResolved = defineLint({ boundaries: negOnlyManifest });
    write(
      dir,
      "vite.config.ts",
      `export default ${JSON.stringify({ lint: { ...negResolved, options: { ...negResolved.options, typeAware: false, typeCheck: false } } })};\n`
    );
    const negRes = spawnSync(join(fixtureRoot, "node_modules/.bin/vp"), ["lint", "--format", "json", "src/ctx/infra/ashell.ts"], {
      cwd: dir,
      encoding: "utf8"
    });
    const negStart = negRes.stdout.indexOf("{");
    assert.ok(negStart >= 0, negRes.stdout + negRes.stderr);
    const negReport = JSON.parse(negRes.stdout.slice(negStart)) as { diagnostics: Array<{ message: string }> };
    assert.ok(negReport.diagnostics.some((d) => d.message.includes("[area-call]")), `expected [area-call] on [!z]shell.ts -> ashell.ts, got: ${negReport.diagnostics.map((d) => d.message).join(" | ")}`);
    write(dir, "src/ctx/domain/qshell.ts", callSrc);
    write(dir, "src/ctx/domain/v-1.ts", callSrc);
    write(dir, "src/locale/en.ts", callSrc);
    write(dir, "src/locale/de.ts", callSrc);
    const r8Manifest: BoundaryManifest = {
      ...r5Manifest,
      packages: {
        "@r5/app": {
          ...r5Manifest.packages["@r5/app"]!,
          entries: [{ file: "src/ctx/domain/ashell.ts" }, { file: "src/ctx/domain/bshell.ts" }],
          areas: {
            azShell: { path: "src/ctx/domain/[a-z]shell.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            cFile: { path: "src/ctx/domain/cshell.ts", imports: [], external: false, workspace: "none", nodeBuiltins: false },
            locale: { path: "src/locale", imports: [], external: false, workspace: "none", nodeBuiltins: false }
          }
        }
      },
      syntax: [
        {
          tag: "az-ban",
          message: "no call outside a..p",
          selectors: ["CallExpression"],
          in: {
            files: ["src/ctx/domain/[a-z]shell.ts"],
            except: Array.from({ length: 16 }, (_, idx) => `src/ctx/domain/${String.fromCharCode(97 + idx)}shell.ts`)
          }
        },
        {
          tag: "signed-range-ban",
          message: "no call in v{-1..01}",
          selectors: ["CallExpression"],
          in: { files: ["src/ctx/domain/v{-1..01}.ts"] }
        },
        {
          tag: "locale-ban",
          message: "no call outside a..d",
          selectors: ["CallExpression"],
          in: { files: ["src/locale/??.ts"], except: ["src/locale/[a-d]?.ts"] }
        }
      ]
    };
    const r8Resolved = defineLint({ boundaries: r8Manifest });
    write(
      dir,
      "vite.config.ts",
      `export default ${JSON.stringify({ lint: { ...r8Resolved, options: { ...r8Resolved.options, typeAware: false, typeCheck: false } } })};\n`
    );
    const r8Res = spawnSync(
      join(fixtureRoot, "node_modules/.bin/vp"),
      ["lint", "--format", "json", "src/ctx/domain/qshell.ts", "src/ctx/domain/v-1.ts", "src/locale/en.ts", "src/locale/de.ts"],
      { cwd: dir, encoding: "utf8" }
    );
    const r8Start = r8Res.stdout.indexOf("{");
    assert.ok(r8Start >= 0, r8Res.stdout + r8Res.stderr);
    const r8Report = JSON.parse(r8Res.stdout.slice(r8Start)) as {
      diagnostics: Array<{ filename?: string; message: string }>;
    };
    const r8Msgs = (suffix: string) => r8Report.diagnostics.filter((d) => (d.filename ?? "").endsWith(suffix)).map((d) => d.message);
    assert.ok(r8Msgs("src/ctx/domain/qshell.ts").some((m) => m.includes("[az-ban]")), `qshell.ts must report [az-ban], got: ${r8Msgs("src/ctx/domain/qshell.ts").join(" | ")}`);
    assert.ok(r8Msgs("src/ctx/domain/v-1.ts").some((m) => m.includes("[signed-range-ban]")), `v-1.ts must report [signed-range-ban], got: ${r8Msgs("src/ctx/domain/v-1.ts").join(" | ")}`);
    assert.ok(r8Msgs("src/locale/en.ts").some((m) => m.includes("[locale-ban]")), `en.ts must report [locale-ban], got: ${r8Msgs("src/locale/en.ts").join(" | ")}`);
    assert.ok(!r8Msgs("src/locale/de.ts").some((m) => m.includes("[locale-ban]")), `de.ts must be exempt from [locale-ban], got: ${r8Msgs("src/locale/de.ts").join(" | ")}`);
    console.log("ok    boundaries: R5 glob parity, extglob, range, nested/empty braces, char-class, and cross-ext test checks passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function testLayoutAndAlias(fixtureRoot: string, baseManifest: BoundaryManifest): Promise<void> {
  testBackwardsCompatibility(fixtureRoot, baseManifest);
  testManifestValidationAndCoverage();
  await testLintCoReportingAndPreGeneratedConfig(fixtureRoot);
  await testR4OwnershipAndOverrideRegressions(fixtureRoot);
  await testR5GlobParityRegressions(fixtureRoot);
}
