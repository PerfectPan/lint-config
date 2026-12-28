#!/usr/bin/env bash
# Runs the floors fixture in test/floors against the shared configs.
# Every dependency there is pinned to the lowest version in package.json's peerDependencies, so a floor
# that stops working (a version gone from npm, a config the old tool cannot load) fails here before a
# consumer hits it. Install the fixture first: `pnpm test:floors` does it, or `pnpm install` inside test/floors.
set -euo pipefail

cd "$(dirname "$0")/../test/floors"
bin=./node_modules/.bin
failures=0

expect_pass() {
  local name="$1"
  shift
  local output
  if output="$("$@" 2>&1)"; then
    printf 'ok    %s\n' "$name"
  else
    printf 'FAIL  %s (expected success)\n%s\n' "$name" "$output"
    failures=$((failures + 1))
  fi
}

expect_fail() {
  local name="$1" pattern="$2"
  shift 2
  local output
  if output="$("$@" 2>&1)"; then
    printf 'FAIL  %s (expected failure)\n%s\n' "$name" "$output"
    failures=$((failures + 1))
  elif grep -qF -- "$pattern" <<<"$output"; then
    printf 'ok    %s\n' "$name"
  else
    printf 'FAIL  %s (missing "%s")\n%s\n' "$name" "$pattern" "$output"
    failures=$((failures + 1))
  fi
}

# The smoke only proves the floors when the fixture really runs them: every devDependency must be
# installed at exactly the version pinned in package.json.
check_pinned_versions() {
  node --input-type=module -e '
    import { readFileSync } from "node:fs";

    const { devDependencies } = JSON.parse(readFileSync("package.json", "utf8"));
    const wrong = [];
    for (const [name, expected] of Object.entries(devDependencies)) {
      if (name === "@perfectpan/lint-config") continue;
      const actual = JSON.parse(readFileSync(`node_modules/${name}/package.json`, "utf8")).version;
      if (actual !== expected) {
        wrong.push(`${name}: installed ${actual}, pinned ${expected}`);
      }
    }
    if (wrong.length > 0) {
      console.error(`not installed at the pinned floor:\n${wrong.join("\n")}`);
      process.exit(1);
    }
  '
}

# The fixture holds every peer of @perfectpan/lint-config so the smoke runs at the advertised floors, and
# check_pinned_versions holds it to its own package.json. This second guard compares those pins with the
# floors the root package.json declares, so raising a floor without re-pinning the fixture fails here
# instead of leaving the floor silently unproven. Ranges are resolved with semver (pinned in the fixture):
# the pin must satisfy the range AND equal its computed minimum, so a higher in-range pin cannot pass as
# proof of the advertised floor. tailwindcss and semver, and the lint-config file link, are fixture-only
# and take no part in this comparison.
check_floors_match() {
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { minVersion, satisfies } from "semver";

    const { peerDependencies } = JSON.parse(readFileSync("../../package.json", "utf8"));
    const { devDependencies } = JSON.parse(readFileSync("package.json", "utf8"));

    const wrong = [];
    for (const [name, range] of Object.entries(peerDependencies)) {
      let floor;
      try {
        floor = minVersion(range).version;
      } catch {
        throw new Error(`unsupported floor range "${range}"`);
      }
      const pin = devDependencies[name];
      if (pin === undefined) {
        wrong.push(`${name}: root floor ${range} but not pinned in test/floors/package.json`);
      } else if (!satisfies(pin, range)) {
        wrong.push(`${name}: pinned ${pin}, outside the root floor range ${range}`);
      } else if (pin !== floor) {
        wrong.push(`${name}: pinned ${pin}, but the advertised floor is ${floor}`);
      }
    }
    if (wrong.length > 0) {
      console.error(`fixture pins do not match the root peerDependencies floors:\n${wrong.join("\n")}`);
      process.exit(1);
    }
  '
}

if ! node -e 'require("./node_modules/@perfectpan/lint-config/package.json")' 2>/dev/null; then
  printf 'FAIL  @perfectpan/lint-config is not installed; run `pnpm install` in test/floors first\n'
  exit 1
fi
expect_pass "fixture: every dependency installed at its pinned floor" check_pinned_versions
expect_pass "fixture: pins match package.json's peerDependencies floors" check_floors_match

# oxlint floor: the shared config loads in the floor oxlint and its rules report.
expect_pass "oxlint: clean source" "$bin/oxlint" -c oxlintrc.json src
expect_fail "oxlint: unused variable" "no-unused-vars" "$bin/oxlint" -c oxlintrc.json invalid/unused-var.ts
expect_fail "oxlint: built-in jsPlugin rule" "lint-config(no-conditional-undefined-spread)" "$bin/oxlint" -c oxlintrc.json invalid/conditional-spread.ts

# oxlint-tsgolint floor: the shared typeAware and typeCheck options run on it, both the type-aware
# rules and the TypeScript diagnostics forwarded into the lint pass.
expect_fail "oxlint: type-aware rule (no-unnecessary-condition)" "no-unnecessary-condition" "$bin/oxlint" -c oxlintrc.json invalid/unnecessary-condition.ts
expect_fail "oxlint: type check (noUncheckedIndexedAccess)" "TS2532" "$bin/oxlint" -c oxlintrc.json invalid/unchecked-index.ts

# oxlint floor: the complexity rule loads there with its options, counts a flat switch as one decision, and is off in
# test files through the shared override.
expect_pass "oxlint: flat switch over a sum type" "$bin/oxlint" -c oxlintrc.json src/flat-switch.ts
expect_fail "oxlint: function with more than 20 branches (complexity)" "eslint(complexity)" "$bin/oxlint" -c oxlintrc.json invalid/complexity.ts
mkdir -p tmp
cp invalid/complexity.ts tmp/complexity.test.ts
expect_pass "oxlint: test function with more than 20 branches" "$bin/oxlint" -c oxlintrc.json tmp/complexity.test.ts

# oxfmt floor: the shared format options load and check.
expect_pass "oxfmt: shared json" "$bin/oxfmt" -c node_modules/@perfectpan/lint-config/oxfmt.json --check src

# typescript floor: the shared tsconfig extends through the package exports and its strict flags report.
expect_pass "tsc: shared base tsconfig" "$bin/tsc" -p tsc/base.json
expect_fail "tsc: noUncheckedIndexedAccess" "TS2532" "$bin/tsc" -p tsc/invalid.json

# vite-plus floor: defineLint's output runs through the floor vp, which uses the project's own oxlint
# (vite-plus 0.2.x bundles an older one; see docs/decisions.md).
expect_pass "vite-plus lint: clean source" "$bin/vp" lint src
expect_fail "vite-plus lint: unused variable" "no-unused-vars" "$bin/vp" lint invalid/unused-var.ts
expect_fail "vite-plus lint: built-in jsPlugin rule" "lint-config(no-conditional-undefined-spread)" "$bin/vp" lint invalid/conditional-spread.ts
expect_fail "vite-plus lint: function with more than 20 branches (complexity)" "eslint(complexity)" "$bin/vp" lint invalid/complexity.ts

# eslint-plugin-better-tailwindcss floor: the tailwind opt-in check loads through defineLint's jsPlugins
# and the rules compile the fixture stylesheet.
expect_pass "tailwind: theme tokens and allowed arbitrary values" "$bin/vp" lint tailwind/badge.tsx
expect_fail "tailwind: unknown class" "better-tailwindcss(no-unknown-classes)" "$bin/vp" lint tailwind/invalid/unknown-class.tsx

expect_pass "vite-plus fmt: clean source" "$bin/vp" fmt --check src
# oxfmt and vite-plus floors: the shared CHANGELOG.* ignore loads and matches at any depth below the config.
expect_fail "oxfmt: changelog fixture is unformatted" "Format issues found" "$bin/oxfmt" -c node_modules/@perfectpan/lint-config/oxfmt.json --check changelog
expect_pass "vite-plus fmt: skips CHANGELOG.md at any depth" "$bin/vp" fmt --check changelog

# jscpd floor: the shared gate profile runs through the floor binary, blocks exact clones and
# AST-similar functions with the zero threshold, and honours consumer-owned ignores and roots.
expect_fail "jscpd: gate blocks an exact clone" "over threshold" "$bin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd.json duplicates
expect_fail "jscpd: gate blocks AST-similar functions" "over threshold" "$bin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd.json ast-similar
expect_pass "jscpd: consumer ignore clears the scan" "$bin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd.json duplicates --ignore '**/clone-*.ts'

# knip floor: the shared policy loads through the spread import and an unreachable file reports.
expect_fail "knip: unreachable file reports at the floor" "Unused files" "$bin/knip" -c knip-smoke/knip.js

# vite-config-policy floor: checkViteConfigPolicy loads test/floors/vite.config.ts via the ESM fallback
# against vite-plus@0.2.4 (which predates resolveConfigFromFile).
check_vite_config_policy_floor() {
  node --input-type=module -e '
    import assert from "node:assert/strict";
    import { fileURLToPath } from "node:url";
    import { checkViteConfigPolicy } from "@perfectpan/lint-config/vite-config-policy";

    const result = await checkViteConfigPolicy({
      root: process.cwd(),
      ignoreDirs: ["boundaries"],
      configs: {
        "vite.config.ts": {
          fmt: true,
          lint: {
            tailwind: {
              stylesheets: [
                { entryPoint: fileURLToPath(new URL("tailwind/theme.css", import.meta.url)), files: ["tailwind/**/*.tsx"] }
              ]
            }
          }
        }
      }
    });
    assert.deepEqual(result.configs, ["vite.config.ts"]);
    assert.deepEqual(result.problems, []);
  '
}
expect_pass "vite-config-policy: validates test/floors/vite.config.ts at the vite-plus floor" check_vite_config_policy_floor

# boundaries floor: the shared boundaries opt-in check loads against the pinned eslint,
# eslint-plugin-boundaries, eslint-import-resolver-typescript and oxlint-plugin-eslint floors.
expect_pass "boundaries: clean application import at the floors" sh -c 'cd boundaries && ../node_modules/.bin/vp lint src/orders/application/use-case.ts'
expect_fail "boundaries: domain cannot import application at the floors" "[layer]" sh -c 'cd boundaries && ../node_modules/.bin/vp lint src/orders/domain/bad.ts'
check_boundaries_vite_config_policy_floor() {
  node --input-type=module -e '
    import assert from "node:assert/strict";
    import { join } from "node:path";
    import { checkViteConfigPolicy } from "@perfectpan/lint-config/vite-config-policy";
    import { manifest } from "./boundaries/manifest.ts";

    const result = await checkViteConfigPolicy({
      root: join(process.cwd(), "boundaries"),
      configs: {
        "vite.config.ts": {
          fmt: true,
          lint: { boundaries: manifest }
        }
      }
    });
    assert.deepEqual(result.configs, ["vite.config.ts"]);
    assert.deepEqual(result.problems, []);
  '
}
expect_pass "vite-config-policy: validates boundaries config at the floors" check_boundaries_vite_config_policy_floor

if ((failures > 0)); then
  printf '\n%d check(s) failed\n' "$failures"
  exit 1
fi
printf '\nall checks passed\n'
