import { fileURLToPath } from "node:url";
import process from "node:process";

import { checkViteConfigPolicy, runViteConfigPolicy } from "@perfectpan/lint-config/vite-config-policy";

const appCss = fileURLToPath(new URL("./tailwind/theme.css", import.meta.url));

const result = await checkViteConfigPolicy({
  configs: {
    "vite.config.ts": {
      fmt: true,
      lint: {
        tailwind: { stylesheets: [{ entryPoint: appCss, files: ["tailwind/**/*.tsx"] }] },
        shadcn: { ui: ["shadcn/components/ui/*.tsx"], elements: ["button"] },
        allowOverrides: [
          {
            files: ["shadcn/components/custom/*.tsx"],
            rules: ["react/no-multi-comp"],
            reason: "Custom shadcn component wrapper directory."
          }
        ]
      }
    },
    "apps/cli/vite.config.ts": {
      fmt: false,
      lint: false
    }
  },
  ignoreDirs: ["tmp"]
});

if (result.problems.length > 0) {
  process.exitCode = await runViteConfigPolicy({ root: process.cwd() });
}
