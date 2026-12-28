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
  /** Named-import allowlists enforced per scope. */
  readonly importNames?: readonly ImportNameRule[];
  /** esquery selectors refused per scope. */
  readonly syntax?: readonly SyntaxRule[];
  /** Ambient globals refused per scope. */
  readonly globals?: readonly GlobalsRule[];
}

export interface PackageRule {
  /** Repository-relative package folder (e.g. `"packages/gateway"`), or `"."` for a single-package repository. */
  readonly folder: string;
  /** Exact npm specifiers allowed in this package (subject to each layer's or area's `external` setting). */
  readonly external: readonly Specifier[];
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
  /** Same-package contexts this context may import through their `public.ts`. */
  readonly dependsOn: readonly (ContextName | { readonly context: ContextName; readonly kind: "type" })[];
}

export interface LayerRule {
  /** Path below the context directory (e.g. `"domain"`, `"domain/<concept>/adapters"` with `*`, `"*"`, or `"."`). */
  readonly path: string;
  /** Same-context layers this layer may import. */
  readonly imports: readonly LayerName[];
  /** `true` uses the package `external` list; an array narrows it; `false` forbids npm imports. */
  readonly external: boolean | readonly Specifier[];
  /** How this layer may import declared workspace dependencies. */
  readonly workspace: "any" | "types" | "none" | readonly PackageName[];
  /** Workspace packages this layer may not import at all, not even as types. */
  readonly hidden?: readonly PackageName[];
  /** How this layer may import `dependsOn` contexts' `public.ts`. */
  readonly upstream: "value" | "type";
  /** Whether Node built-ins (`node:*` and core modules, including `import("node:*")` types) are allowed. */
  readonly nodeBuiltins: boolean;
}

export interface AreaRule {
  /** Package-relative directory or file path/glob (e.g. `"src/bootstrap"` or `"src/hooks.ts"`). */
  readonly path: string;
  /** Same-package areas or `context:<name>` entries this area may import. */
  readonly imports: readonly (`context:${ContextName}` | (AreaName & {}))[];
  /** `true` uses the package `external` list; an array narrows it; `false` forbids npm imports. */
  readonly external: boolean | readonly Specifier[];
  /** How this area may import declared workspace dependencies. */
  readonly workspace: "any" | "types" | "none" | readonly PackageName[];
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

/** Generates the `jsPlugins`, `settings` and `overrides` used by `defineLint({ boundaries: manifest })`. */
export declare function boundaryLint(manifest: BoundaryManifest): BoundaryLint;

/**
 * Returns the parts of the generated boundary config (`jsPlugins`, `settings`, `overrides`) missing from or
 * overridden after the expected positions in `lintConfig`.
 */
export declare function missingBoundaryRules(
  lintConfig: OxlintConfig | undefined,
  manifest: BoundaryManifest
): string[];

/**
 * Checks the manifest against the repository on disk: workspace packages, `package.json` dependencies vs
 * `dependsOn`/`external`, acyclic package and context graphs, declared entries and `public.ts` existence, and source
 * file coverage under each package's `src/`.
 */
export declare function checkManifest(manifest: BoundaryManifest): { problems: string[] };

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
  /** Config file relative to `root` wrapped to disable type-aware linting. Defaults to `"vite.config.ts"`. */
  readonly configFile?: string;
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
