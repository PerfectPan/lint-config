# Boundaries: shared architecture boundary check (design)

Status: implemented as `@perfectpan/lint-config/boundaries` (for #8); adoption PRs across the three repositories are
pending.

## Goal

agent-kit, rivus-agent and rss-summary each enforce a context-first DDD layout with their own generator
(agent-kit `infra/architecture/`, ~1.1k lines plus a ~400-line case runner; rivus `infra/architecture/`, ~1.3k lines
plus a ~240-line case runner; rss-summary `scripts/architecture/`, ~800 lines on the TypeScript 6 compiler API). The
three generators encode the same ideas with different code. This design replaces all three with one opt-in check:

```ts
lint: defineLint({ boundaries: manifest });
```

The repository keeps only data (its manifest) and its cases. Every rule that is code today in one of the three
repositories is either expressed by a primitive below or listed under [What stays local](#what-stays-local).

## Model

The manifest describes four things: packages, contexts inside them, the layers a context kind holds, and the root
areas of a package that belong to no context. Everything else is a located rule: a specifier, a piece of syntax or a
global that is allowed or refused in a scope.

```ts
interface BoundaryManifest {
  root: string; // absolute repository root
  manifestPath: string; // quoted in messages, e.g. "infra/architecture/boundaries.ts"
  packages: Record<PackageName, PackageRule>;
  layers: Record<LayerName, LayerRule>; // the layer table; no shared default
  kinds: Record<ContextKind, readonly LayerName[]>;
  /** Exact specifiers allowed only in files matching the given repository-relative globs. */
  pinned?: Record<Specifier, readonly Glob[]>; // specifier allowed only in these files
  dynamicImportExcept?: readonly Glob[]; // repository-relative globs exempted from [dynamic-import]
  importNames?: readonly ImportNameRule[]; // named-import allowlists per scope
  syntax?: readonly SyntaxRule[]; // esquery selectors refused per scope
  globals?: readonly GlobalsRule[]; // globals refused per scope
  testBoundaries?: boolean | TestBoundaryOptions; // opt-in cross-context/cross-package test facade rules (default off)
}

interface TestBoundaryOptions {
  testDirs?: readonly FilePath[]; // default: ["test", "tests", "__tests__"] (concrete relative dirs, no wildcards)
  exclude?: readonly Glob[]; // repository-relative globs excluded from test boundary checks
}

interface PackageRule {
  folder: string; // "packages/gateway", or "." for a single-package repository
  external: readonly Specifier[]; // exact npm specifiers
  bundledExternal?: readonly PackageName[]; // runtime deps carried for bundled private workspaces (no src import grant)
  dependsOn: readonly Dependency[]; // workspace packages
  exports?: Record<Subpath, "value" | "type">; // what other packages may import; "." is the root entry
  entries?: readonly EntryRule[]; // package entry files
  contexts: Record<ContextName, ContextRule>;
  areas?: Record<AreaName, AreaRule>; // bootstrap/, testing/, shared lib/, shell files
  forbidInternalIndex?: boolean; // forbid internal index.ts[x] outside entries/facades/exact index areas
}

interface Dependency {
  package: PackageName;
  subpaths?: readonly Subpath[]; // default: every subpath the target exports
  kind?: "value" | "type"; // "type" = declaration-level import type only
  from?: readonly Glob[]; // package-relative files that may import it; default all
}

interface ContextRule {
  kind: ContextKind; // "business" | "technical" | "extension" | repo-defined
  directory?: string; // under src/ (nested paths like "integrations/feed" allowed); "." = root context
  entry?: string | false; // facade file (default "public.ts"); false = no facade
  dependsOn: readonly (ContextName | { context: ContextName; kind: "type" })[];
  layerLayouts?: Readonly<Partial<Record<LayerName, LayerLayout>>>; // replaces LayerRule.layout per context
  forbidInternalIndex?: boolean; // forbid internal index.ts[x] outside the context facade
}

interface WorkspaceGrant {
  package: "*" | PackageName;
  subpaths?: readonly Subpath[];
  kind?: "value" | "type";
}
type WorkspaceAccess = "any" | "types" | "none" | readonly (PackageName | WorkspaceGrant)[];

interface LayerRule {
  path: string; // below the context: "domain", "domain/*/adapters", "*", "."
  imports: readonly (`area:${AreaName}` | LayerName)[]; // same-context layers or same-package areas
  external: boolean | readonly Specifier[]; // package allowlist, or a narrower list
  workspace: WorkspaceAccess;
  hidden?: readonly Specifier[]; // packages or <package>/<subpath> hidden even as types
  upstream: "value" | "type"; // how it may import dependsOn contexts' facade / layers
  nodeBuiltins: boolean;
  kindGated?: boolean; // false omits [context-kind] when a kind omits this layer
  layout?: LayerLayout; // optional allow/forbid globs relative to the layer directory
}

interface LayerLayout {
  allow: readonly Glob[];
  forbid?: readonly Glob[];
}

interface AreaRule {
  path?: string; // package-relative dir or file glob; optional on areas.entry with entries
  imports: readonly (AreaName | `context:${ContextName}`)[];
  external: boolean | readonly Specifier[];
  workspace: WorkspaceAccess;
  nodeBuiltins: boolean;
  localImports?: Record<File, readonly string[]>; // exact relative specifiers per file (agent-kit shells)
}

interface EntryRule {
  file: string; // package-relative
  pure?: boolean; // only named re-exports
  exportStar?: boolean; // default false
}

// A scope selects files by layer, kind, area, package or glob; `except` removes globs.
type Scope = { layers?; kinds?; areas?; packages?; files?: Glob[]; except?: Glob[] };
interface SyntaxRule {
  tag: string;
  message: string;
  selectors: string[];
  in: Scope;
}
interface ImportNameRule {
  specifier: string;
  allow: string[];
  typeOnly?: boolean;
  tag: string;
  in: Scope;
}
interface GlobalsRule {
  names: string[];
  tag: string;
  in: Scope;
}
```

Element types are `<package>:<context>:<layer>` and `<package>:<area>`. A file outside every declared element fails
`[undeclared-source]`; a layer directory that its context's kind lacks fails `[context-kind]`.

## What the check reports

Every message starts with its tag, which the case runner matches on.

| Tag                                               | Source primitive                                     | Rule used                                                         |
| ------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------- |
| `layer`, `relative-escape`, `unresolved`          | `layers`, `areas`, `contexts`                        | `boundaries/dependencies`                                         |
| `external-dependency`                             | `PackageRule.external`, `LayerRule.external`         | `boundaries/dependencies`                                         |
| `package-dependency`, `deep-import`, `types-only` | `dependsOn`, `exports`                               | `boundaries/dependencies`                                         |
| `context-dependency`                              | `ContextRule.dependsOn`                              | `boundaries/dependencies`                                         |
| `test-boundary`                                   | `testBoundaries` (cross-context test facade check)   | `boundaries/dependencies`                                         |
| `entry`                                           | `entries` (entries are importable only from outside) | `boundaries/dependencies`                                         |
| `node-builtin`                                    | `nodeBuiltins`                                       | `import/no-nodejs-modules` plus an `import("node:x")` type policy |
| `pinned`                                          | `pinned`                                             | `no-restricted-imports` plus a `TSImportType` selector            |
| `import-name` (or the rule's tag)                 | `importNames`                                        | `no-restricted-imports` with `allowImportNames`                   |
| `context-kind`, `undeclared-source`               | `kinds`, element coverage                            | `no-restricted-syntax` on `Program`                               |
| `layout`                                          | `LayerLayout`, `layerLayouts`, `forbidInternalIndex` | `boundary-layout/path` JS rule + `checkManifest`                  |
| `entry-purity`, `entry-export`                    | `EntryRule`                                          | `no-restricted-syntax`                                            |
| `dynamic-import`, `source-file`                   | always on (`.d.ts`/`.js` under `src/` hide imports)  | `no-restricted-syntax`                                            |
| repository tags                                   | `syntax`, `globals`                                  | `no-restricted-syntax`, `no-restricted-globals`                   |

### Generation

The generator emits one `boundaries/dependencies` override over every source file (policies ordered forbidden
defaults, then allows, then restrictions, so each message names what stays refused) and one override per region for
the per-file rules. oxlint replaces a rule's options wholesale when overrides overlap, so regions are the distinct
globs of all scopes, sorted from least to most specific, and each region excludes the more specific regions after it
(the rivus approach). `defineLint` places the boundary overrides last; a repository that needs to adjust a generated
rule changes the manifest, not a later override.

The check supports both repository-root `vp lint` (`boundaries: manifest`) and per-package `vp lint`
(`boundaries: { manifest, package }`), projecting the same workspace manifest into package-relative overrides for
repositories such as agent-kit.

## Dependencies

`eslint-plugin-boundaries` (>= 7.4.5), `eslint-import-resolver-typescript` (>= 4.4.5), `eslint` (its peer) and
`oxlint-plugin-eslint` (>= 1.94.0) become optional peers of this package, needed only with `boundaries`. Replacing
them with a built-in oxlint JS plugin is possible later (relative imports in all three repositories use explicit
extensions and no `paths` aliases) but out of scope.

## Shared test helpers

`@perfectpan/lint-config/boundaries` also exports, without depending on a test framework:

- `allowed`, `rejects`, `fresh`: the case constructors both repositories already share.
- `createCaseRunner({ root, prepare, perPackage })`: copies the tracked files to a temporary directory
  (falling back to a directory walk outside Git), links `node_modules`, disables type-aware linting in the copy, runs
  `vp lint --format json` in batches of non-conflicting cases (either at the root or per package when
  `perPackage: true`) and returns `{ case, reported, passed, diagnostics }` per case, with `close()` removing the
  temporary directory. `Case.pkg` is the repository-relative package folder (e.g. `"packages/gateway"` or `"."`).
  `prepare(copy)` lets a repository add fixture packages to its manifest.
- `checkManifest(manifest, { ignoreFolders })`: workspace packages vs `packages` (excluding matching non-library
  workspace globs via `ignoreFolders`), `package.json` dependencies vs `dependsOn`/`external`/`bundledExternal`
  (accepting `devDependencies` for `external` on `"private": true` packages), acyclic package and context graphs,
  declared entries and facade files exist, every source file is covered.

## Mapping

| Concept                    | agent-kit                                                                                                                                                                                 | rivus-agent                                                                                                                | rss-summary                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Package                    | workspace package                                                                                                                                                                         | workspace package                                                                                                          | the repository (`folder: "."`)                                                                            |
| Context                    | the package (`directory: "."`); published packages with `entries` get one context per entry                                                                                               | `contexts`                                                                                                                 | `modules`; `integrations/<service>` are technical contexts; `kernel` is a context every module depends on |
| Kinds                      | business (default), provider                                                                                                                                                              | business, technical, extension                                                                                             | business, technical, app                                                                                  |
| Layer table                | `layers` (lib imports lib only; infra not adapters)                                                                                                                                       | `contextLayers` (lib sees domain)                                                                                          | `layerDependencies` (no adapters, no lib)                                                                 |
| Cross-package access       | `siblingEntries` → `exports`; `spiImports` → `subpaths: ["spi"]`; `typesOnly` → `kind: "type"`; `testsOnly` → not in `dependsOn` (tests are outside `src/`); `publicImports` → `subpaths` | `dependsOn` + utils/superagent subpaths → `subpaths`; plugin → agent `kind: "type"`; extension `workspaceImports` → `from` | n/a                                                                                                       |
| Workspace access per layer | `workspace: kernel / kernel-and-types` + `hidden` → `workspace: [kernel]` / `"types"` plus a `hidden` list                                                                                | `workspace` per layer                                                                                                      | n/a                                                                                                       |
| Areas                      | shells (`localImports` = `shellImports`), provider service files                                                                                                                          | `rootLayers` (bootstrap, testing), gateway `src/lib`                                                                       | `app/`, `entry`                                                                                           |
| Entries                    | `public.ts`, `spi.ts`, `effect.ts`                                                                                                                                                        | `packageEntries`, `pureProjections`, `noExportStarEntries`                                                                 | module `index.ts` (`indexOnly`)                                                                           |
| Pinned specifiers          | `externalOnlyIn`; Effect `allowedPaths` (`effect`, `@effect/*`, workspace `/effect` entries)                                                                                              | `sdkLocations`                                                                                                             | `playwrightFiles`                                                                                         |
| Syntax rules               | source-file, agent markers (generated selectors)                                                                                                                                          | dynamic-import, create-require, effect-runner, application-effect, model-decode, bootstrap-decode, structural-guard        | `effectRunFiles`                                                                                          |
| Import names               | none                                                                                                                                                                                      | domain-effect, utils-result                                                                                                | none                                                                                                      |
| Globals                    | none                                                                                                                                                                                      | domain, utils forbidden globals                                                                                            | none                                                                                                      |

## What stays local

- agent-kit: extracting agent markers from provider `facts.ts` (it produces `syntax` entries), provider slim-entry
  graphs, `@effect/vitest` test-block settings, the published-entry layout checks in `manifest.test.ts`.
- rivus-agent: deriving extension group members from `package-api-boundaries.ts` (it produces `packages` entries),
  the package API reports, Context Map doc-drift tests.
- rss-summary: the source-vocabulary text check stays a repository test. Directory layout and internal-barrel checks
  are now opt-in primitives in `@perfectpan/lint-config/boundaries` (`LayerLayout`, `layerLayouts`,
  `forbidInternalIndex`).

### Choosing `business`, stateless `policy`, or `technical`

- **`business` (`domain + application + infra`):** owns write-side state invariants/aggregates (which may contain
  child `entities/` and emit `events/`) or port-orchestrated use cases.
- **Stateless rule core (e.g. `policy`: `domain + adapters`, optional narrow `lib/`):** zero IO and no write-side
  aggregates/entities, yet owns dense product decision logic separated from `external` `Schema` decoding in
  `adapters/`. Use building-block subdirectories (`value-objects/`, `services/`, `errors/`, `factories/`,
  `adapters/`) when concepts separate cleanly.
- **`technical` (`lib + infra`):** protocol parsing, persistence, IO pipelines, or thin wrappers where domain
  building blocks cannot meaningfully be separated from codecs and IO glue.

Each of these produces manifest data or runs as a repository test; none needs a hook into the generator.

## Migration

The API is frozen only when all three repositories fit it, so the work lands as one release:

1. Implement `/boundaries` in this repository with `test/boundaries` cases (against `test/fixtures/boundaries`) for each tag and each context kind.
2. Open draft adoption PRs in rivus-agent, agent-kit and rss-summary that install this branch's commit. For rivus and
   agent-kit, the existing cases (about 183 and 368) must report the same tags, and `vp lint --format json` over the
   unchanged tree must report the same diagnostics as before. rss-summary ports its cases to the shared runner.
3. Fix the model where a repository does not fit, then release a minor version and repoint the three PRs at the tag.

## Resolved decisions

- **`hidden?: readonly Specifier[]` is a `LayerRule` field:** accepts whole package names or `<package>/<subpath>`
  entries that a layer may not import at all, not even as types. Hidden restrictions run after `types-only`, `workspace`
  and `deep-import` restrictions for packages in `dependsOn`, so a violation always reports `[layer]` (while
  undeclared packages still report `[package-dependency]`).
- **Fine-grained `WorkspaceAccess`, `area:<name>`, `entry`, `kindGated` and `dynamicImportExcept`:**
  `LayerRule.workspace` and `AreaRule.workspace` accept `{ package: "*" | PackageName, subpaths?, kind? }` grants so
  repositories can express mixed value/type subpath grants (e.g. rivus-agent `@rivus/utils` in pure layers and
  agent-kit `kernel-and-types`). `LayerRule.imports` accepts `"area:<name>"` for package-level shared areas.
  `ContextRule.entry` supports custom facade filenames (`"index.ts"`) or `false` (no facade). `LayerRule.kindGated:
false` lets a layer directory appear inside contexts whose kind omits that layer without reporting `[context-kind]`.
  `BoundaryManifest.dynamicImportExcept` exempts declared module-loader files from `[dynamic-import]`.
- **Per-package projection (`{ manifest, package }`):** `boundaryLint`, `missingBoundaryRules`, `defineLint({
boundaries })`, `vite-config-policy`, and `createCaseRunner({ perPackage: true })` support repositories that run
  `vp lint` per package while keeping one workspace-wide manifest. Undeclared packages fail closed with
  `[undeclared-source]`.
- **agent-kit provider packages are modeled as areas, not a new context kind:** each provider declares its per-service
  files (for example `src/facts.ts`, `src/hooks.ts`, `src/usage.ts`) under `PackageRule.areas`, with `entries`
  listing the externally importable service files.
- **Nested context directories and flat layer paths:** `ContextRule.directory` allows nested paths under `src/` (such
  as `"integrations/feed"` for rss-summary) as long as contexts do not overlap or escape `src/`. `LayerRule.path`
  accepts `"."` for layer-less contexts and `"*"` for extension responsibility directories; layer directories omitted
  from a kind fail `[context-kind]` (at any depth inside kinds with a `"*"` layer).
- **Package-level `src/` hygiene:** `SOURCE_FILES` covers `.ts` and `.tsx` (excluding `*.d.ts` and test files);
  `source-file` rejects `.d.ts`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` and `.cts` under `src/`.
- **Exact `exports` complement and subpath pins:** `deep-import` builds an exact picomatch complement of the target's
  declared `exports` (handling nested and prefix-overlapping subpaths). `pinned` blocks a specifier and its subpaths
  unless a more specific subpath of that package is allowed in the same region, in which case the root and any other
  declared subpaths of that workspace package are blocked explicitly (Rust `regex` has no lookahead).
- **Coordinate conventions:** `pinned` globs and `Scope.files`/`Scope.except` are repository-relative; `AreaRule.path`,
  `AreaRule.localImports` keys, `EntryRule.file` and `Dependency.from` are package-relative. `BoundaryManifest.root`
  should be derived from `import.meta.url` so `createCaseRunner` copies resolve against the temporary directory.
