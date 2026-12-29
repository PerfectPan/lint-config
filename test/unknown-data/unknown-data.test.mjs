import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";

import { checkUnknownData } from "../../unknown-data/index.js";

const tempDirs = [];

function makeWorkspace(files) {
  // Mixed case guards TS 7.1 getConfiguredProject path normalization on case-insensitive filesystems.
  const dir = mkdtempSync(join(tmpdir(), "UnknownData-Test-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return dir;
}

const BASE_TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    jsx: "preserve"
  },
  include: ["src/**/*", "test/**/*"]
});

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("checkUnknownData", () => {
  it("catches typeof, in, Array.isArray, globalThis.Array.isArray, and unconstrained generics", async () => {
    const root = makeWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/checks.ts": [
        "export function checkTypeof(v: unknown): boolean {",
        '  return typeof v === "string";',
        "}",
        "export function checkIn(v: any): boolean {",
        '  return "id" in v;',
        "}",
        "export function checkArray(v: unknown): boolean {",
        "  return Array.isArray(v);",
        "}",
        "export function checkGlobalArray(v: unknown): boolean {",
        "  return globalThis.Array.isArray(v);",
        "}",
        "export function checkGeneric<T>(v: T): boolean {",
        '  return typeof v === "number";',
        "}"
      ].join("\n")
    });

    const result = await checkUnknownData({ root });
    assert.deepEqual(result.files, ["src/checks.ts"]);
    assert.equal(result.exempted, 0);
    assert.equal(result.problems.length, 5);
    assert.match(result.problems[0], /^src\/checks\.ts:2:10: runtime "typeof" check on unknown value/u);
    assert.match(result.problems[1], /^src\/checks\.ts:5:10: runtime "in" check on any value/u);
    assert.match(result.problems[2], /^src\/checks\.ts:8:10: runtime "Array\.isArray" check on unknown value/u);
    assert.match(result.problems[3], /^src\/checks\.ts:11:10: runtime "Array\.isArray" check on unknown value/u);
    assert.match(result.problems[4], /^src\/checks\.ts:14:10: runtime "typeof" check on unknown value/u);
  });

  it("passes clean typed code, known unions, constrained generics, and undeclared global typeof", async () => {
    const root = makeWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/clean.ts": [
        "export function fromUnion(v: string | number): boolean {",
        '  return typeof v === "string";',
        "}",
        "export function fromObject(v: { id: string } | { code: number }): boolean {",
        '  return "id" in v;',
        "}",
        "export function fromArrayUnion(v: readonly string[] | string): boolean {",
        "  return Array.isArray(v);",
        "}",
        "export function fromConstrained<T extends string | number>(v: T): boolean {",
        '  return typeof v === "string";',
        "}",
        "export function fromUndeclared(): boolean {",
        "  // @ts-expect-error testing undeclared global typeof",
        '  return typeof UndeclaredGlobal !== "undefined";',
        "}"
      ].join("\n")
    });

    const result = await checkUnknownData({ root });
    assert.deepEqual(result.files, ["src/clean.ts"]);
    assert.equal(result.exempted, 0);
    assert.deepEqual(result.problems, []);
  });

  it("skips test files by default and checks them when includeTests is true", async () => {
    const root = makeWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/a.test.ts": 'export const f = (v: unknown) => typeof v === "string";\n',
      "test/helper.ts": 'export const g = (v: unknown) => typeof v === "number";\n',
      "src/ok.ts": "export const ok = 1;\n"
    });

    const defaultResult = await checkUnknownData({ root });
    assert.deepEqual(defaultResult.files, ["src/ok.ts"]);
    assert.deepEqual(defaultResult.problems, []);

    const withTests = await checkUnknownData({ root, includeTests: true });
    assert.deepEqual(withTests.files, ["src/a.test.ts", "src/ok.ts", "test/helper.ts"]);
    assert.equal(withTests.problems.length, 2);
  });

  it("supports all 4 exception classes across statement, function, JSDoc, inner expression, and trailing scopes", async () => {
    const root = makeWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/allowed.ts": [
        "interface Brand { readonly __brand: unique symbol; readonly tag: string; }",
        "// unknown-data-allow: brand-guard -- nominal check spans function body",
        "/** Checks whether a value carries the brand tag. */",
        "export function isBrand(v: unknown, extra: any): v is Brand {",
        '  return typeof v === "object" && v !== null && "tag" in extra;',
        "}",
        "/** Deeply freezes a value at runtime.",
        " * unknown-data-allow: deep-freeze -- runtime object graph walk",
        " */",
        "export function deepFreeze(v: unknown): unknown {",
        '  if (Array.isArray(v) || (typeof v === "object" && v !== null)) {',
        "    return v;",
        "  }",
        "  return v;",
        "}",
        "export function checkUnion(v: unknown): boolean {",
        "  if (",
        "    // unknown-data-allow: known-union -- narrowed caller contract",
        '    typeof v === "string"',
        "  ) {",
        "    return true;",
        "  }",
        "  return false;",
        "}",
        "export function checkWeakKey(v: unknown): boolean {",
        '  return typeof v === "object" && v !== null; // unknown-data-allow: weak-collection -- WeakMap key guard',
        "}"
      ].join("\n")
    });

    const result = await checkUnknownData({ root });
    assert.deepEqual(result.problems, []);
    assert.equal(result.exempted, 6);
  });

  it("reports malformed unknown-data-allow comments", async () => {
    const root = makeWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/bad-directive.ts": [
        "// unknown-data-allow: nope -- invalid class",
        'export const a = (v: unknown) => typeof v === "string";',
        "// unknown-data-allow: brand-guard",
        'export const b = (v: unknown) => typeof v === "number";',
        "// unknown-data-allow: brand-guard --   ",
        'export const c = (v: unknown) => typeof v === "boolean";'
      ].join("\n")
    });

    const result = await checkUnknownData({ root });
    const invalid = result.problems.filter((p) => p.includes("invalid unknown-data-allow comment"));
    assert.equal(invalid.length, 3);
  });

  it("reports unused unknown-data-allow comments above import, class, typed check, and clean file", async () => {
    const root = makeWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/dep.ts": "export const dep = 1;\n",
      "src/unused.ts": [
        "// unknown-data-allow: brand-guard -- above import",
        'import { dep } from "./dep.js";',
        "// unknown-data-allow: deep-freeze -- above class",
        "export class Box {",
        "  readonly value = dep;",
        "  check(v: unknown): boolean {",
        '    return typeof v === "string";',
        "  }",
        "}",
        "// unknown-data-allow: known-union -- above typed check",
        'export const typed = (s: string | number) => typeof s === "string";'
      ].join("\n"),
      "src/empty-unused.ts": [
        "// unknown-data-allow: weak-collection -- nothing here",
        "export const value = 42;"
      ].join("\n")
    });

    const result = await checkUnknownData({ root });
    const unused = result.problems.filter((p) => p.includes("unused unknown-data-allow"));
    const runtime = result.problems.filter((p) => p.includes('runtime "typeof" check'));
    assert.equal(unused.length, 4);
    assert.equal(runtime.length, 1);
    assert.match(runtime[0], /^src\/unused\.ts:7:12:/u);
  });

  it("ignores unknown-data-allow text inside strings, template literals, regexes, and JSX text", async () => {
    const root = makeWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/literals.tsx": [
        'export const s = "// unknown-data-allow: bogus";',
        "export const t = `",
        "// unknown-data-allow: bogus",
        "`;",
        "export const r = /unknown-data-allow: bogus/u;",
        "export const el = <div>unknown-data-allow: bogus</div>;",
        "export const interpolated = (v: unknown) => `${/* unknown-data-allow: known-union -- inside expr */ typeof v}`;"
      ].join("\n")
    });

    const result = await checkUnknownData({ root });
    assert.deepEqual(result.problems, []);
    assert.equal(result.exempted, 1);
  });

  it("supports explicit tsconfigs, exclude globs, deduplication, missing tsconfigs, and empty dirs", async () => {
    const root = makeWorkspace({
      "tsconfig.a.json": JSON.stringify({
        compilerOptions: { strict: true, noEmit: true, skipLibCheck: true },
        include: ["src/**/*.ts"]
      }),
      "tsconfig.b.json": JSON.stringify({
        compilerOptions: { strict: true, noEmit: true, skipLibCheck: true },
        include: ["src/**/*.ts"]
      }),
      "src/shared.ts": 'export const f = (v: unknown) => typeof v === "string";\n',
      "src/generated/gen.ts": 'export const g = (v: unknown) => typeof v === "number";\n'
    });

    const dedup = await checkUnknownData({
      root,
      tsconfigs: ["tsconfig.a.json", "tsconfig.b.json"],
      exclude: ["**/generated/**"]
    });
    assert.deepEqual(dedup.files, ["src/shared.ts"]);
    assert.equal(dedup.problems.length, 1);

    const missingCfg = await checkUnknownData({
      root,
      tsconfigs: ["missing.json"]
    });
    assert.deepEqual(missingCfg.problems, ["missing.json: tsconfig file does not exist"]);

    const emptyRoot = makeWorkspace({});
    const noCfg = await checkUnknownData({ root: emptyRoot });
    assert.deepEqual(noCfg.problems, ["no tsconfig.json found"]);
  });

  it("reports tsconfig parsing diagnostics, handles JSX/multiline trailing directives, union generics, .d.mts, and ./ exclude", async () => {
    const brokenRoot = makeWorkspace({
      "tsconfig.json": "{ invalid json"
    });
    const broken = await checkUnknownData({ root: brokenRoot });
    assert.ok(broken.problems.length > 0, "malformed tsconfig must report a parsing problem");

    const emptyMatchRoot = makeWorkspace({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, noEmit: true },
        include: ["missing/**/*.ts"]
      })
    });
    const emptyMatch = await checkUnknownData({ root: emptyMatchRoot });
    assert.ok(emptyMatch.problems.length > 0, "empty include tsconfig must report a parsing problem");

    const edgeRoot = makeWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/types.d.mts": "export declare const x: unknown;\n",
      "src/edge.tsx": [
        "export function optionalGeneric<T>(v?: T): boolean {",
        '  return typeof v === "string";',
        "}",
        "export function multilineTrailing(v: unknown): boolean {",
        '  return typeof v === "number"; /*',
        "   * unknown-data-allow: known-union -- trailing multiline block comment",
        "   */",
        "}",
        "export function jsxComment(v: unknown) {",
        "  return (",
        "    <div>",
        "      {/* unknown-data-allow: known-union -- standalone JSX comment */}",
        "      {typeof v}",
        "      {/* unknown-data-allow: known-union -- same-line JSX comment */}{typeof v}",
        "    </div>",
        "  );",
        "}"
      ].join("\n")
    });
    const edge = await checkUnknownData({ root: edgeRoot });
    assert.deepEqual(edge.files, ["src/edge.tsx"]);
    assert.equal(edge.exempted, 3);
    assert.equal(edge.problems.length, 1);
    assert.match(edge.problems[0], /^src\/edge\.tsx:2:10: runtime "typeof" check on unknown value/u);

    const anchorRoot = makeWorkspace({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, noEmit: true, skipLibCheck: true },
        include: ["index.ts", "src/**/*"]
      }),
      "index.ts": 'export const badRoot = (v: unknown) => typeof v === "string";\n',
      "src/index.ts": 'export const badNested = (v: unknown) => typeof v === "string";\n'
    });
    const anchored = await checkUnknownData({
      root: anchorRoot,
      tsconfigs: ["tsconfig.json"],
      exclude: ["./index.ts"]
    });
    assert.deepEqual(anchored.files, ["src/index.ts"]);
    assert.equal(anchored.problems.length, 1);
  });

  it("rejects TypeScript 6 without @typescript/native and resolves @typescript/native alias when present", async () => {
    const req = createRequire(join(process.cwd(), "package.json"));
    const ts7Dir = dirname(req.resolve("typescript/package.json"));
    const ts6Pkg = JSON.stringify({
      name: "typescript",
      version: "6.0.3"
    });

    const ts6OnlyRoot = makeWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/check.ts": 'export const check = (v: unknown) => typeof v === "string";\n',
      "node_modules/typescript/package.json": ts6Pkg,
      "node_modules/typescript/index.js": "export {};\n"
    });

    const rejected = await checkUnknownData({ root: ts6OnlyRoot });
    assert.deepEqual(rejected.problems, [
      'unknown-data: resolved "typescript" package does not expose sync or unstable/sync (requires TypeScript >=7.0.2)'
    ]);

    const withNativeRoot = makeWorkspace({
      "tsconfig.json": BASE_TSCONFIG,
      "src/check.ts": 'export const check = (v: unknown) => typeof v === "string";\n',
      "node_modules/typescript/package.json": ts6Pkg,
      "node_modules/typescript/index.js": "export {};\n"
    });
    mkdirSync(join(withNativeRoot, "node_modules/@typescript"), { recursive: true });
    symlinkSync(ts7Dir, join(withNativeRoot, "node_modules/@typescript/native"), "dir");

    const withNative = await checkUnknownData({ root: withNativeRoot });
    assert.deepEqual(withNative.files, ["src/check.ts"]);
    assert.equal(withNative.problems.length, 1);
    assert.match(withNative.problems[0], /^src\/check\.ts:1:38: runtime "typeof" check on unknown value/u);
  });
});
