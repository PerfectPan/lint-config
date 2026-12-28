import { defineLint, fmt } from "@perfectpan/lint-config/vite-plus";
import { defineConfig } from "vite-plus";

import { manifest } from "./manifest.ts";

export default defineConfig({
  fmt,
  lint: defineLint({
    boundaries: manifest
  })
});
