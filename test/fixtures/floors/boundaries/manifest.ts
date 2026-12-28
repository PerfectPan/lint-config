import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { BoundaryManifest } from "@perfectpan/lint-config/boundaries";

export const manifest: BoundaryManifest = {
  root: realpathSync.native(fileURLToPath(new URL(".", import.meta.url))),
  manifestPath: "manifest.ts",
  packages: {
    "floors-boundaries-fixture": {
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
    },
    application: {
      path: "application",
      imports: ["domain", "application"],
      external: false,
      workspace: "none",
      upstream: "value",
      nodeBuiltins: false
    }
  },
  kinds: {
    business: ["domain", "application"]
  }
};
