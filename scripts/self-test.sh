#!/usr/bin/env bash
# Runs the consumer fixture in test/fixtures/consumer against the shared configs.
# Each negative case must fail with a specific diagnostic, so a config that silently
# stops applying (for example a broken `extends`) cannot pass by accident.
set -euo pipefail

cd "$(dirname "$0")/../test/fixtures/consumer"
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

check_lint() {
  local label="$1"
  shift
  expect_pass "$label: clean source" "$@" src
  expect_fail "$label: unused variable" "no-unused-vars" "$@" invalid/unused-var.ts
  expect_fail "$label: const used before declaration" "no-use-before-define" "$@" invalid/use-before-define.ts
  expect_fail "$label: function called above its declaration" "no-use-before-define" "$@" invalid/use-before-define-function.ts
  expect_fail "$label: unneeded optional chain and nullish fallback" "no-unnecessary-condition" "$@" invalid/unnecessary-condition.ts
  expect_fail "$label: unbraced if body" "eslint(curly)" "$@" invalid/unbraced-if.ts
  expect_fail "$label: type check (noUncheckedIndexedAccess)" "TS2532" "$@" invalid/unchecked-index.ts
  expect_fail "$label: denyWarnings" "no-console" "$@" invalid/warning.ts
  expect_fail "$label: unused disable directive" "Unused oxlint-disable directive" "$@" invalid/unused-directive.ts
  expect_fail "$label: file name not kebab-case" "unicorn(filename-case)" "$@" invalid/FooBar.tsx
  expect_pass "$label: framework route parameter file names" "$@" src/routes
  expect_fail "$label: route parameter followed by more name" "unicorn(filename-case)" "$@" "invalid/[id]Helper.ts"
  expect_fail "$label: source file over 400 lines" "eslint(max-lines)" "$@" tmp/long-source.ts
  expect_pass "$label: test file over 400 lines" "$@" tmp/long-source.test.ts
  expect_pass "$label: source file under 400 non-blank non-comment lines" "$@" tmp/commented-source.ts
  expect_fail "$label: function over 200 lines" "eslint(max-lines-per-function)" "$@" tmp/long-function.ts
  expect_pass "$label: test function over 200 lines" "$@" tmp/long-function.test.ts
  expect_pass "$label: flat switch over a sum type" "$@" src/flat-switch.ts
  expect_fail "$label: function with more than 20 branches" "eslint(complexity)" "$@" invalid/complexity.ts
  expect_pass "$label: test function with more than 20 branches" "$@" tmp/complexity.test.ts
  expect_fail "$label: nesting deeper than 4" "eslint(max-depth)" "$@" invalid/deep-nesting.ts
  expect_pass "$label: test nesting deeper than 4" "$@" tmp/deep-nesting.test.ts
  expect_fail "$label: conditional empty-object spread (ternary)" "lint-config(no-conditional-undefined-spread)" "$@" invalid/conditional-spread-ternary.ts
  expect_fail "$label: conditional object spread (&&)" "lint-config(no-conditional-undefined-spread)" "$@" invalid/conditional-spread-logical.ts
  expect_fail "$label: unsafe type assertion" "no-unsafe-type-assertion" "$@" invalid/unsafe-type-assertion.ts
  expect_pass "$label: test unsafe type assertion" "$@" tmp/unsafe-type-assertion.test.ts
  expect_fail "$label: orphan colocated test under src/" "lint-config(no-orphan-colocated-test)" "$@" tmp/src/orphan.test.ts
  expect_pass "$label: fixture test under test/.../src/ is excluded" "$@" tmp/test/fixtures/src/fixture.test.ts
  expect_fail "$label: two components in one .tsx" "react(no-multi-comp)" "$@" invalid/two-components.tsx
}

# Enabling the react plugin in an override also enables its rules in every category the repository turns on,
# and several of them misfire on Solid. The override must turn off every react rule except react/no-multi-comp;
# this fails when an oxlint upgrade adds a react rule the override does not list yet.
check_react_override() {
  node --input-type=module -e '
    import { execFileSync } from "node:child_process";
    import { lint } from "@perfectpan/lint-config/vite-plus";

    const { rules } = lint.overrides.find((override) => override.plugins?.includes("react"));
    const listed = JSON.parse(execFileSync("node_modules/.bin/oxlint", ["--rules", "-f", "json"], { encoding: "utf8" }));
    const missing = listed
      .filter(({ scope, value }) => scope === "react" && value !== "no-multi-comp")
      .map(({ value }) => `react/${value}`)
      .filter((name) => rules[name] !== "off");
    if (missing.length > 0) {
      console.error(`not turned off in the react override: ${missing.join(", ")}`);
      process.exit(1);
    }
  '
}

# defineLint adds nothing for tailwind or shadcn unless they are given, and literalValues: false drops only the
# literal-value rule.
check_define_lint_switches() {
  node --input-type=module -e '
    import assert from "node:assert/strict";
    import { defineLint, lint } from "@perfectpan/lint-config/vite-plus";

    for (const config of [defineLint(), defineLint({ tailwind: false, shadcn: false, jsPlugins: null })]) {
      assert.deepEqual(config.jsPlugins, lint.jsPlugins);
      assert.equal(config.jsPlugins.length, 1);
      assert.deepEqual(config.overrides, lint.overrides);
      assert.deepEqual(config.rules, lint.rules);
    }
    const stylesheets = [{ entryPoint: "/theme.css", files: ["src/**"] }];
    const withTailwind = defineLint({ tailwind: { stylesheets } });
    assert.equal(withTailwind.jsPlugins[0], lint.jsPlugins[0]);
    assert.equal(withTailwind.jsPlugins.length, 2);
    const on = withTailwind.overrides.at(-1).rules;
    const off = defineLint({ tailwind: { stylesheets, literalValues: false } }).overrides.at(-1).rules;
    assert.ok("better-tailwindcss/no-restricted-classes" in on);
    assert.deepEqual(Object.keys(off), Object.keys(on).filter((name) => name !== "better-tailwindcss/no-restricted-classes"));
  '
}

check_removed_exports() {
  node --input-type=module -e '
    import assert from "node:assert/strict";

    await assert.rejects(
      () => import("@perfectpan/lint-config/oxlint.json", { with: { type: "json" } }),
      { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" }
    );
    await assert.rejects(
      () => import("@perfectpan/lint-config/oxfmt.json", { with: { type: "json" } }),
      { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" }
    );
    const policy = await import("@perfectpan/lint-config/vite-config-policy");
    assert.equal("runViteConfigPolicy" in policy, false);
    const boundaries = await import("@perfectpan/lint-config/boundaries");
    assert.equal("diffBoundaryLint" in boundaries, false);
  '
}

# Generated fixtures under tmp/ so the committed tree stays short.
mkdir -p tmp/src tmp/test/fixtures/src
for i in $(seq 1 401); do
  printf 'export const value%d = %d;\n' "$i" "$i"
done >tmp/long-source.ts
cp tmp/long-source.ts tmp/long-source.test.ts

{
  for i in $(seq 1 100); do
    printf '// comment %d\n\n' "$i"
  done
  for i in $(seq 1 350); do
    printf 'export const value%d = %d;\n' "$i" "$i"
  done
} >tmp/commented-source.ts

{
  printf 'export function longFunction(): number {\n  let total = 0;\n'
  for i in $(seq 1 200); do
    printf '  total += %d;\n' "$i"
  done
  printf '  return total;\n}\n'
} >tmp/long-function.ts
cp tmp/long-function.ts tmp/long-function.test.ts

cp invalid/deep-nesting.ts tmp/deep-nesting.test.ts
cp invalid/complexity.ts tmp/complexity.test.ts
cp invalid/unsafe-type-assertion.ts tmp/unsafe-type-assertion.test.ts
printf 'export const orphanTest = true;\n' >tmp/src/orphan.test.ts
printf 'export const fixtureTest = true;\n' >tmp/test/fixtures/src/fixture.test.ts

check_lint "vite-plus lint" "$bin/vp" lint
printf '%s\n' '{"extends":["../../../../oxlint.json"],"jsPlugins":["../../../../oxlint-plugin.js"],"rules":{"lint-config/no-empty-object-branch":"error"}}' >tmp/empty-obj-oxlint.json
expect_pass "vite-plus lint: empty-object branch off by default" "$bin/vp" lint invalid/empty-object-branch.ts
expect_fail "oxlint: opt-in no-empty-object-branch rejects ternary empty object" "lint-config(no-empty-object-branch)" "$bin/oxlint" -c tmp/empty-obj-oxlint.json invalid/empty-object-branch.ts
expect_pass "oxlint: opt-in no-empty-object-branch passes clean source" "$bin/oxlint" -c tmp/empty-obj-oxlint.json src
expect_pass "react override turns off every react rule except no-multi-comp" check_react_override
expect_pass "removed exports stay unexported" check_removed_exports

# defineLint's tailwind and shadcn checks run only through vite-plus, where test/fixtures/consumer/vite.config.ts enables them.
expect_pass "tailwind: theme tokens and allowed arbitrary values" "$bin/vp" lint tailwind/badge.tsx
expect_fail "tailwind: unknown class" "better-tailwindcss(no-unknown-classes)" "$bin/vp" lint tailwind/invalid/unknown-class.tsx
expect_fail "tailwind: concatenated class" "better-tailwindcss(no-concatenated-classes)" "$bin/vp" lint tailwind/invalid/concatenated-class.tsx
for literal in length hex colour-function; do
  expect_fail "tailwind: literal $literal in an arbitrary value" "better-tailwindcss(no-restricted-classes)" "$bin/vp" lint "tailwind/invalid/literal-$literal.tsx"
done

expect_pass "shadcn: ui files, Slot and a test rendering <button>" "$bin/vp" lint shadcn/components shadcn/toolbar.tsx shadcn/toolbar.test.tsx
expect_fail "shadcn: <button> outside components/ui" "react(forbid-elements)" "$bin/vp" lint shadcn/invalid/raw-button.tsx
expect_fail "shadcn: Radix primitive outside components/ui" "eslint(no-restricted-imports)" "$bin/vp" lint shadcn/invalid/radix-import.tsx
expect_fail "shadcn: repository's own import restriction still applies" "node:fs" "$bin/vp" lint shadcn/invalid/local-restricted-import.tsx
expect_pass "defineLint: tailwind and shadcn off by default, literalValues switch" check_define_lint_switches

expect_pass "vite-plus fmt" "$bin/vp" fmt --check src
expect_fail "oxfmt defaults differ from fixture" "Format issues found" "$bin/oxfmt" -c oxfmt-defaults.json --check src

# Release tools write CHANGELOG.*, and @changesets/changelog-github indents the blank lines of a multi-paragraph
# summary. The shared ignore skips it at any depth below a repository config that spreads fmt.
expect_fail "oxfmt defaults: changelog fixture is unformatted" "Format issues found" "$bin/oxfmt" -c oxfmt-defaults.json --check changelog
expect_pass "vite-plus fmt: skips CHANGELOG.md at any depth" "$bin/vp" fmt --check changelog

for variant in base node bundler; do
  expect_pass "tsc tsconfig/$variant.json" "$bin/tsc" -p "tsc/$variant.json"
  expect_fail "tsc tsconfig/$variant.json strict flags" "TS2532" "$bin/tsc" -p "tsc/$variant.strict.json"
done
expect_pass "tsc tsconfig/exact-optional.json" "$bin/tsc" -p tsc/exact-optional.json
expect_fail "tsc tsconfig/exact-optional.json strict flags" "TS2375" "$bin/tsc" -p tsc/exact-optional.strict.json

expect_pass "tsc consumer config files (vite-plus types, defineLint, doc-translations, readme-policy, vite-config-policy, unknown-data)" "$bin/tsc" -p tsc/config-files.json
expect_pass "doc-translations: pairs, structure, links, anchors and stamps" node --test ../../doc-translations/doc-translations.test.mjs
expect_pass "readme-policy: top-level section whitelist, order, bilingual parity and CLI" node --test ../../readme-policy/readme-policy.test.mjs
expect_pass "vite-config-policy: discovery, fmt/lint baselines, tailwind/shadcn, boundaries, and allowOverrides" node --test ../../vite-config-policy/vite-config-policy.test.mjs
expect_pass "unknown-data: clean consumer sources pass (TS 7.1)" node --input-type=module -e 'import assert from "node:assert/strict"; import { checkUnknownData } from "@perfectpan/lint-config/unknown-data"; const r = await checkUnknownData({ tsconfigs: ["tsc/node.json"] }); assert.ok(r.files.length > 0); assert.deepEqual(r.problems, []);'
expect_pass "unknown-data: unit and directive suite" node --test ../../unknown-data/unknown-data.test.mjs

# The boundaries fixture: exercises @perfectpan/lint-config/boundaries (types, generator, checkManifest,
# missingBoundaryRules and createCaseRunner across every tag and context kind).
expect_pass "boundaries: tsc fixture config and test script" sh -c 'cd ../boundaries && ./node_modules/.bin/tsc --noEmit -p tsconfig.json'
expect_pass "boundaries: vp lint clean fixture" sh -c 'cd ../boundaries && ./node_modules/.bin/vp lint'
expect_pass "boundaries: checkManifest, missingBoundaryRules and createCaseRunner lint cases" node ../../boundaries/run-tests.ts

# The quality fixture: the two jscpd profiles and the shared Knip policy, each proven against real scans
# with consumer-owned roots and ignores. Reports live under the gitignored tmp/ tree and are removed even
# when a case fails.
cd ../quality
qbin=./node_modules/.bin
QUALITY_TMP=tmp/quality-checks
cleanup() { rm -rf "$QUALITY_TMP"; }
trap cleanup EXIT
rm -rf "$QUALITY_TMP"
mkdir -p "$QUALITY_TMP"

expect_pass "jscpd gate: clean and behaviourally different functions pass" "$qbin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd.json src
expect_fail "jscpd gate: exact clone over the zero threshold" "over threshold" "$qbin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd.json src exact renamed vendored
expect_pass "jscpd gate: consumer ignore clears the scan" "$qbin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd.json src exact --ignore '**/exact-*.ts'
expect_fail "jscpd gate: AST-similar functions fail the zero threshold" "over threshold" "$qbin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd.json ast-similar
expect_fail "jscpd gate: renamed-identifier functions fail through AST similarity" "over threshold" "$qbin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd.json renamed
cp ast-similar/callbacks.ts "$QUALITY_TMP/callbacks.test.ts"
expect_pass "jscpd gate: AST similarity leaves test files out" "$qbin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd.json "$QUALITY_TMP/callbacks.test.ts"
expect_fail "jscpd gate: an empty directory fails the scan" "jscpd analyzed no files" sh -c 'empty="$(mktemp -d)" && ./node_modules/.bin/jscpd --config node_modules/@perfectpan/lint-config/jscpd.json "$empty"; status=$?; rm -rf "$empty"; exit $status'
expect_fail "jscpd gate: the shared file carries no ignores of its own" "over threshold" "$qbin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd.json vendored
expect_pass "jscpd audit: a normalized scan is not a gate" "$qbin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd-audit.json exact --output "$QUALITY_TMP/audit-exact"
expect_pass "jscpd audit: the renamed pair is a distinct kind" "$qbin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd-audit.json renamed --output "$QUALITY_TMP/audit-renamed"
expect_pass "jscpd audit: the mixed scan is not a gate" "$qbin/jscpd" --config node_modules/@perfectpan/lint-config/jscpd-audit.json src ast-similar --output "$QUALITY_TMP/audit-src-ast"
expect_pass "jscpd audit: the path-free config reads from another working directory" sh -c 'cd src && ../node_modules/.bin/jscpd --config ../node_modules/@perfectpan/lint-config/jscpd-audit.json . --output ../'"$QUALITY_TMP"'/audit-cwd'
expect_pass "jscpd audit: an isolated config without similarity is written" node ../../quality/no-similarity-config.mjs "$QUALITY_TMP/no-similarity.json"
expect_pass "jscpd audit: the similarity-less config reports nothing" "$qbin/jscpd" --config "$QUALITY_TMP/no-similarity.json" ast-similar --output "$QUALITY_TMP/audit-no-similarity"
expect_pass "jscpd audit: pair, kind and behaviour assertions" node ../../quality/audit-kinds.mjs "$QUALITY_TMP"

expect_pass "knip: ordinary vs production vs strict assertions" node ../../quality/knip-modes.mjs
expect_pass "knip: reachable sources pass" sh -c 'cd knip-clean && ../node_modules/.bin/knip'
expect_fail "knip: a configuration hint fails under the shared policy" "Configuration hints" sh -c 'cd knip-hints && ../node_modules/.bin/knip'
expect_pass "published declarations compose: KnipConfig" ../consumer/node_modules/.bin/tsc -p tsc/tsconfig.json

if ((failures > 0)); then
  printf '\n%d check(s) failed\n' "$failures"
  exit 1
fi
printf '\nall checks passed\n'
