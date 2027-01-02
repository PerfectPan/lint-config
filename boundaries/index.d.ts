import type { OxlintConfig } from "vite-plus/lint";

export type PackageName = string;
export type ContextName = string;
export type ContextKind = string;
export type LayerName = string;
export type AreaName = string;
export type Specifier = string;
export type Subpath = string;
export type Glob = string;
export type FilePath = string;

/** Opt-in cross-context and cross-package facade enforcement for test files. */
export interface TestBoundaryOptions {
  /** Concrete relative test dirs (no wildcards) checked under each package, `src/`, and repo root. Defaults to `["test", "tests", "__tests__"]`. */
  readonly testDirs?: readonly FilePath[];
  /** Repository-relative globs excluded from test boundary enforcement (e.g. fixture trees). */
  readonly exclude?: readonly Glob[];
}

/**
 * Architecture boundary manifest describing workspace packages, contexts, layer rules, root areas and located rules.
 * `root` should be derived from `import.meta.url` so `createCaseRunner` resolves the copied repository automatically.
 */
export interface BoundaryManifest {
  /** Absolute repository root path. */
  readonly root: string;
  /** Path quoted in diagnostic messages, e.g. `"infra/architecture/boundaries.ts"`. */
  readonly manifestPath: string;
  /** Every workspace package (or the single package with `folder: "."`). */
  readonly packages: Readonly<Record<PackageName, PackageRule>>;
  /** Repository-defined layer table; there is no shared default. */
  readonly layers: Readonly<Record<LayerName, LayerRule>>;
  /** Which layers each context kind allows. Directories for layers a kind omits fail `[context-kind]`. */
  readonly kinds: Readonly<Record<ContextKind, readonly LayerName[]>>;
  /** Exact specifiers allowed only in files matching the given repository-relative globs. */
  readonly pinned?: Readonly<Record<Specifier, readonly Glob[]>>;
  /** Repository-relative globs exempted from `[dynamic-import]`. */
  readonly dynamicImportExcept?: readonly Glob[];
  /** Named-import allowlists enforced per scope. */
  readonly importNames?: readonly ImportNameRule[];
  /** esquery selectors refused per scope. */
  readonly syntax?: readonly SyntaxRule[];
  /** Ambient globals refused per scope. */
  readonly globals?: readonly GlobalsRule[];
  /** Opt-in cross-context (`[test-boundary]`) and cross-package (`[deep-import]`, `[relative-escape]`) test facade enforcement. Off by default. */
  readonly testBoundaries?: boolean | TestBoundaryOptions;
}

export interface PackageRule {
  /** Repository-relative package folder (e.g. `"packages/gateway"`), or `"."` for a single-package repository. */
  readonly folder: string;
  /** Exact npm specifiers allowed in this package (subject to each layer's or area's `external` setting). */
  readonly external: readonly Specifier[];
  /**
   * Base npm package names declared in `package.json` `dependencies` solely because this package bundles/inlines
   * private workspace packages that use them. Satisfies `checkManifest` without granting import access to this
   * package's own `src/`.
   */
  readonly bundledExternal?: readonly PackageName[];
  /** Workspace packages this package may import. */
  readonly dependsOn: readonly Dependency[];
  /** Subpaths other packages may import; `"."` is the root entry. */
  readonly exports?: Readonly<Record<Subpath, "value" | "type">>;
  /** Package entry files; importable only from outside the package. */
  readonly entries?: readonly EntryRule[];
  /** Contexts inside `<folder>/src/`. */
  readonly contexts: Readonly<Record<ContextName, ContextRule>>;
  /** Non-context areas (e.g. `bootstrap`, `testing`, shared `lib`, shell files, or per-service provider files). */
  readonly areas?: Readonly<Record<AreaName, AreaRule>>;
  /** When `true`, forbids internal `index.ts`/`index.tsx` files inside `src/` outside declared entries, facades, and exact-file `index.ts` areas. */
  readonly forbidInternalIndex?: boolean;
}

export interface Dependency {
  readonly package: PackageName;
  /** Allowed subpaths; defaults to every subpath the target exports (or all if the target omits `exports`). */
  readonly subpaths?: readonly Subpath[];
  /** `"type"` permits declaration-level type imports and inline type specifiers only. */
  readonly kind?: "value" | "type";
  /** Package-relative globs of files allowed to import this dependency; defaults to all files in the package. */
  readonly from?: readonly Glob[];
}

export interface ContextRule {
  readonly kind: ContextKind;
  /** Path under `<folder>/src/`; defaults to the context name. `"."` places the context at the package `src/` root. */
  readonly directory?: string;
  /**
   * Facade file relative to the context directory (defaults to `"public.ts"` for non-root contexts).
   * `false` means the context has no facade file; declared importers may import its active layers directly.
   */
  readonly entry?: string | false;
  /** Same-package contexts this context may import through their facade (or active layers when `entry: false`). */
  readonly dependsOn: readonly (ContextName | { readonly context: ContextName; readonly kind: "type" })[];
  /** Per-context directory layout overrides replacing `LayerRule.layout` for active layers. */
  readonly layerLayouts?: Readonly<Partial<Record<LayerName, LayerLayout>>>;
  /** When `true`, forbids internal `index.ts`/`index.tsx` files inside this context outside its declared `entry` facade. */
  readonly forbidInternalIndex?: boolean;
}

export interface WorkspaceGrant {
  /** Target workspace package name, or `"*"` for all declared dependencies not in `hidden`. */
  readonly package: "*" | (PackageName & {});
  /** Allowed subpaths (e.g. `["result"]` or `["."]`); defaults to all subpaths granted by `PackageRule.dependsOn`. */
  readonly subpaths?: readonly Subpath[];
  /** `"type"` permits type-only imports; defaults to `"value"`. */
  readonly kind?: "value" | "type";
}

export type WorkspaceAccess = "any" | "types" | "none" | readonly (PackageName | WorkspaceGrant)[];

/** Declarative directory layout constraint evaluated relative to a layer's physical directory. */
export interface LayerLayout {
  /** At least one relative glob must match each source (and colocated test) file under the layer. */
  readonly allow: readonly Glob[];
  /** Relative globs rejected even if matched by `allow`. */
  readonly forbid?: readonly Glob[];
}

export interface LayerRule {
  /** Path below the context directory (e.g. `"domain"`, `"domain/<concept>/adapters"` with `*`, `"*"`, or `"."`). */
  readonly path: string;
  /** Same-context layers or same-package `area:<name>` targets this layer may import. */
  readonly imports: readonly (`area:${AreaName}` | (LayerName & {}))[];
  /** `true` uses the package `external` list; an array narrows it; `false` forbids npm imports. */
  readonly external: boolean | readonly Specifier[];
  /** How this layer may import declared workspace dependencies. */
  readonly workspace: WorkspaceAccess;
  /** Workspace packages (or `<package>/<subpath>` entries) this layer may not import at all, not even as types. */
  readonly hidden?: readonly Specifier[];
  /** How this layer may import `dependsOn` contexts' facade (or active layers when `entry: false`). */
  readonly upstream: "value" | "type";
  /** Whether Node built-ins (`node:*` and core modules, including `import("node:*")` types) are allowed. */
  readonly nodeBuiltins: boolean;
  /** When `false`, omitting this layer from a kind does not report `[context-kind]`. Defaults to `true`. */
  readonly kindGated?: boolean;
  /** Optional directory layout enforced by both `checkManifest` and the `boundary-layout/path` oxlint rule (`[layout]`). */
  readonly layout?: LayerLayout;
}

export interface AreaRule {
  /** Package-relative directory or file path/glob (e.g. `"src/bootstrap"`). Optional only on `areas.entry` when `entries` is non-empty. */
  readonly path?: string;
  /** Same-package areas or `context:<name>` entries this area may import. */
  readonly imports: readonly (`context:${ContextName}` | (AreaName & {}))[];
  /** `true` uses the package `external` list; an array narrows it; `false` forbids npm imports. */
  readonly external: boolean | readonly Specifier[];
  /** How this area may import declared workspace dependencies. */
  readonly workspace: WorkspaceAccess;
  /** Whether Node built-ins are allowed. */
  readonly nodeBuiltins: boolean;
  /** Exact relative import specifiers permitted per package-relative file (e.g. shell bindings). */
  readonly localImports?: Readonly<Record<FilePath, readonly string[]>>;
}

export interface EntryRule {
  /** Package-relative entry file path (e.g. `"src/index.ts"`). */
  readonly file: string;
  /** When `true`, only named re-exports (and `export *` if `exportStar: true`) are allowed. */
  readonly pure?: boolean;
  /** Defaults to `false`, refusing `export *` under `[entry-export]`. */
  readonly exportStar?: boolean;
}

/** Selects files by package, context kind, layer, area or repository-relative globs; `except` excludes globs. */
export interface Scope {
  readonly layers?: readonly LayerName[];
  readonly kinds?: readonly ContextKind[];
  readonly areas?: readonly AreaName[];
  readonly packages?: readonly PackageName[];
  readonly files?: readonly Glob[];
  readonly except?: readonly Glob[];
}

export interface SyntaxRule {
  readonly tag: string;
  readonly message: string;
  readonly selectors: readonly string[];
  readonly in: Scope;
}

export interface ImportNameRule {
  readonly specifier: string;
  readonly allow: readonly string[];
  /** When `true`, imports and re-exports from `specifier` must be type-only. */
  readonly typeOnly?: boolean;
  /** Diagnostic tag prefix; defaults to `"import-name"` when empty. */
  readonly tag: string;
  readonly in: Scope;
}

export interface GlobalsRule {
  readonly names: readonly string[];
  readonly tag: string;
  readonly in: Scope;
}

export interface BoundaryLint {
  readonly jsPlugins: NonNullable<OxlintConfig["jsPlugins"]>;
  readonly settings: NonNullable<OxlintConfig["settings"]>;
  readonly overrides: NonNullable<OxlintConfig["overrides"]>;
}

/** Options to generate boundary overrides for one package in a per-package lint setup. */
export interface PackageBoundaryOptions {
  readonly manifest: BoundaryManifest;
  readonly package: PackageName;
}

export type BoundaryOptions = BoundaryManifest | PackageBoundaryOptions;

/** Generates the `jsPlugins`, `settings` and `overrides` used by `defineLint({ boundaries })`. */
export declare function boundaryLint(options: BoundaryOptions): BoundaryLint;

/**
 * Returns the parts of the generated boundary config (`jsPlugins`, `settings`, `overrides`) missing from or
 * overridden after the expected positions in `lintConfig`.
 */
export declare function missingBoundaryRules(lintConfig: OxlintConfig | undefined, options: BoundaryOptions): string[];

export interface CheckManifestOptions {
  /** Repository-relative workspace folder globs excluded from the undeclared-workspace check (e.g. `["apps/*", "infra/*"]`). */
  readonly ignoreFolders?: readonly Glob[];
}

/**
 * Checks the manifest against the repository on disk: workspace packages, `package.json` dependencies vs
 * `dependsOn`/`external`/`bundledExternal`, acyclic package and context graphs, declared entries and facade existence,
 * and source file coverage under each package's `src/`.
 */
export declare function checkManifest(
  manifest: BoundaryManifest,
  options?: CheckManifestOptions
): { problems: string[] };

export interface Case {
  readonly name: string;
  /** Package directory relative to repository root (e.g. `"packages/gateway"` or `"."`). */
  readonly pkg: string;
  /** Package-relative file path. Existing files have `source` appended; new files are created and removed after. */
  readonly path: string;
  readonly source: string;
  readonly expected: readonly string[];
}

export interface CaseDiagnostic {
  readonly message: string;
  readonly code?: string;
  readonly filename: string;
  readonly severity: string;
  readonly help?: string;
}

export interface CaseResult {
  readonly case: Case;
  readonly reported: readonly string[];
  readonly passed: boolean;
  readonly diagnostics: readonly CaseDiagnostic[];
}

export interface CaseRunnerOptions {
  /** Repository root to copy into a temporary directory. */
  readonly root: string;
  /** Optional hook run after copying tracked files and linking `node_modules`, before running lint batches. */
  readonly prepare?: (copy: string) => void | Promise<void>;
  /** Run `vp lint` inside each case's package directory instead of once at the repository root. */
  readonly perPackage?: boolean;
}

export interface CaseRunner {
  run(cases: readonly Case[]): Promise<CaseResult[]>;
  close(): void;
}

/** Returns a fresh file path in the directory of `path` so the case keeps its layer without modifying real files. */
export declare function fresh(path: string, extension?: string): string;
export declare function allowed(name: string, pkg: string, path: string, source: string): Case;
export declare function rejects(
  name: string,
  pkg: string,
  path: string,
  source: string,
  rule: string | readonly string[],
  ...more: string[]
): Case;
export declare function createCaseRunner(options: CaseRunnerOptions): CaseRunner;
