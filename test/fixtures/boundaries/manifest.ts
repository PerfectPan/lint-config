import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { BoundaryManifest } from "@perfectpan/lint-config/boundaries";

const root = realpathSync.native(fileURLToPath(new URL(".", import.meta.url)));

export const manifest: BoundaryManifest = {
  root,
  manifestPath: "manifest.ts",
  packages: {
    "@fixture/kit": {
      folder: "packages/kit",
      external: [],
      dependsOn: [],
      exports: {
        ".": "value",
        types: "type",
        spi: "value",
        util: "value"
      },
      entries: [
        { file: "src/index.ts", pure: true },
        { file: "src/types.ts" },
        { file: "src/spi.ts" },
        { file: "src/util.ts" }
      ],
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
    },
    "@fixture/port": {
      folder: "packages/port",
      external: [],
      dependsOn: [],
      exports: { ".": "value" },
      entries: [{ file: "src/index.ts", exportStar: true }],
      contexts: {},
      areas: {
        src: {
          path: "src",
          imports: ["src"],
          external: false,
          workspace: "none",
          nodeBuiltins: true
        }
      }
    },
    "@fixture/provider-demo": {
      folder: "packages/provider-demo",
      external: [],
      dependsOn: [{ package: "@fixture/kit", subpaths: ["spi"] }],
      entries: [{ file: "src/hooks.ts" }, { file: "src/usage.ts" }],
      contexts: {},
      areas: {
        facts: {
          path: "src/facts.ts",
          imports: [],
          external: false,
          workspace: "none",
          nodeBuiltins: false
        },
        hooks: {
          path: "src/hooks.ts",
          imports: ["facts"],
          external: false,
          workspace: ["@fixture/kit"],
          nodeBuiltins: false
        },
        usage: {
          path: "src/usage.ts",
          imports: ["facts"],
          external: false,
          workspace: ["@fixture/kit"],
          nodeBuiltins: false
        }
      }
    },
    "@fixture/ext-demo": {
      folder: "packages/ext-demo",
      external: [],
      dependsOn: [{ package: "@fixture/kit", subpaths: ["."] }],
      entries: [{ file: "src/index.ts", pure: true }],
      contexts: {
        "ext-demo": { kind: "extension", directory: ".", dependsOn: [] }
      }
    },
    "@fixture/app": {
      folder: "packages/app",
      external: ["fake-sdk", "fake-names", "fake-util"],
      dependsOn: [
        { package: "@fixture/kit", subpaths: [".", "types", "util"] },
        { package: "@fixture/kit", subpaths: ["spi"], from: ["src/bootstrap/**"] },
        { package: "@fixture/port" },
        { package: "@fixture/ext-demo", kind: "type" }
      ],
      entries: [{ file: "src/index.ts", pure: true }, { file: "src/main.ts" }],
      contexts: {
        orders: { kind: "business", dependsOn: ["billing", { context: "audit", kind: "type" }] },
        billing: { kind: "business", dependsOn: [] },
        audit: { kind: "business", dependsOn: [] },
        feed: { kind: "technical", directory: "integrations/feed", dependsOn: ["billing"] }
      },
      areas: {
        bootstrap: {
          path: "src/bootstrap",
          imports: ["bootstrap", "shared-lib", "context:orders"],
          external: true,
          workspace: "any",
          nodeBuiltins: true
        },
        "shared-lib": {
          path: "src/lib",
          imports: ["shared-lib"],
          external: ["fake-util", "fake-names"],
          workspace: "none",
          nodeBuiltins: false
        },
        shell: {
          path: "src/shell.ts",
          imports: [],
          external: false,
          workspace: "none",
          nodeBuiltins: false,
          localImports: {
            "src/shell.ts": ["./bootstrap/wire.js"]
          }
        },
        entry: {
          path: "src/index.ts",
          imports: ["bootstrap"],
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
      imports: ["domain", "lib"],
      external: false,
      workspace: "types",
      hidden: ["@fixture/port"],
      upstream: "type",
      nodeBuiltins: false
    },
    adapters: {
      path: "domain/*/adapters",
      imports: ["domain", "adapters", "lib"],
      external: ["fake-names"],
      workspace: "none",
      upstream: "type",
      nodeBuiltins: false
    },
    application: {
      path: "application",
      imports: ["domain", "adapters", "application", "lib"],
      external: ["fake-names"],
      workspace: "any",
      upstream: "value",
      nodeBuiltins: false
    },
    infra: {
      path: "infra",
      imports: ["domain", "adapters", "application", "infra", "lib"],
      external: true,
      workspace: "any",
      upstream: "value",
      nodeBuiltins: true
    },
    lib: {
      path: "lib",
      imports: ["domain", "adapters", "lib"],
      external: ["fake-names"],
      workspace: ["@fixture/kit"],
      upstream: "type",
      nodeBuiltins: false
    },
    extension: {
      path: "*",
      imports: ["extension"],
      external: true,
      workspace: "any",
      upstream: "value",
      nodeBuiltins: true
    }
  },
  kinds: {
    business: ["domain", "adapters", "application", "infra", "lib"],
    technical: ["lib", "infra"],
    extension: ["extension"]
  },
  pinned: {
    "fake-sdk": ["packages/app/src/orders/infra/**"],
    "@fixture/kit": ["packages/app/src/bootstrap/**", "packages/provider-demo/src/**", "packages/ext-demo/src/**"],
    "@fixture/kit/types": ["packages/app/src/bootstrap/**", "packages/app/src/orders/domain/**"],
    "@fixture/kit/util": ["packages/app/src/orders/infra/**", "packages/app/src/bootstrap/**"]
  },
  importNames: [
    {
      specifier: "fake-names",
      allow: ["Allowed"],
      tag: "import-name",
      in: { layers: ["adapters", "lib"] }
    },
    {
      specifier: "fake-names",
      allow: ["AllowedType"],
      typeOnly: true,
      tag: "names-type",
      in: { packages: ["@fixture/app"], areas: ["shared-lib"], files: ["packages/app/src/lib/**"] }
    }
  ],
  syntax: [
    {
      tag: "no-new-date",
      message: "pass a clock instead of calling new Date() directly",
      selectors: ["NewExpression[callee.name='Date']"],
      in: {
        layers: ["domain", "application"],
        except: ["packages/app/src/orders/application/exempt/**", "**/cross-exempt/**"]
      }
    }
  ],
  globals: [
    {
      names: ["process", "Buffer"],
      tag: "domain-global",
      in: { layers: ["domain", "adapters", "lib"] }
    }
  ]
};
