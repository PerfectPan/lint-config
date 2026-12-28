import { defineLint, fmt } from "@perfectpan/lint-config/vite-plus";
import { defineConfig } from "vite-plus";

import { manifest } from "./manifest.ts";

export default defineConfig({
  fmt,
  lint: defineLint({
    boundaries: manifest,
    overrides: [
      // Boundary overrides go last, so this earlier override cannot disable node-builtin checks.
      {
        files: ["packages/app/src/**/*.ts"],
        rules: { "import/no-nodejs-modules": "off" }
      }
    ]
  })
});
