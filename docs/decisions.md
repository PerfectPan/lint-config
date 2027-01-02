# Decisions

Why each shared setting and opt-in check is what it is. Record the reason for a new rule or flag here.

## Lint

- **Categories:** `correctness` is an error. Other categories stay off by default; a repository opts in per category
  (for example `"suspicious": "warn"`).
- **Plugins:** `import`, `node`, `oxc`, `promise`, `typescript`, `unicorn`, `vitest`. Their `correctness` rules run
  by default; rules in other categories run only when a repository enables them. `react` is enabled only in an
  override for `.jsx` and `.tsx` files, for the single rule described under [File rules](#file-rules).
- **`denyWarnings: true`:** a warning fails the run. Rules are either worth fixing (error) or not worth reporting
  (off); a warning that never fails CI accumulates until nobody reads the output.
- **`reportUnusedDisableDirectives: "error"`:** a stale `oxlint-disable` comment is an error, so suppressions are
  removed once the code no longer needs them.
- **`typeAware` and `typeCheck`:** type-aware rules and TypeScript diagnostics run inside the lint pass through
  `oxlint-tsgolint`, using the repository's `tsconfig.json`. A lint run therefore also reports type errors.
- **Rules:** `no-unused-vars` and `no-unsafe-optional-chaining` are errors. `vitest/no-conditional-expect` is off,
  because tests that branch on a result type and assert each branch are a common, readable pattern.
- **`curly: ["error", "all"]`:** every `if`, `else`, `for`, `while` and `do` body is braced, including single
  statements. An unbraced body invites the bug where a second statement is added at the same indentation but runs
  unconditionally, and braced bodies keep diffs to the changed line. `oxlint --fix` inserts the braces on one line
  (`if (x) {return 1;}`); running the formatter afterwards expands the block onto separate lines.
- **`no-unnecessary-condition` with `allowConstantLoopConditions: "always"`:** a condition, optional chain or `??`
  whose outcome the types already decide is an error (type-aware; runs through the `typeAware` pass above). An
  optional chain or fallback on a value that is never nullish hides the real shape of the data and survives refactors
  that make a field required; schemas at the boundary make fields required, and this rule removes the leftover
  `?.` and `??`. It does not ban `?.` or `??` on genuinely optional values — only on values the types prove are
  never nullish or always falsy. `allowConstantLoopConditions: "always"` keeps `while (true)` as the intentional
  infinite-loop idiom; `while (false)` and other constant loop conditions still fail. `checkTypePredicates` keeps
  its default (`false`).
- **`no-use-before-define`:** a `const`, `let`, `var`, `class`, `enum` or `function` declaration in any scope —
  including an arrow-function constant and a name in an `export { name }` list — must not be referenced above its
  declaration, so a file reads top-down and the reader meets a name's definition before its use. Function
  declarations are checked too: they hoist, but a single reading order for every kind of name (helpers above their
  callers, the entry at the bottom) was chosen over the "entry first, helpers below" order that hoisting allows.
  TypeScript already rejects a direct top-level read in the temporal dead zone (TS2448–TS2450); this rule also
  catches references inside function bodies, which only fail at runtime when the function runs before the
  declaration. The cost of checking functions is that two functions that call each other cannot both be declared
  first: keep one `// oxlint-disable-next-line no-use-before-define` with the reason on it, or restructure (for
  example by passing one function to the other). Type-only references stay allowed through the default
  `ignoreTypeReferences`.
- **Built-in JS plugin (`oxlint-plugin.js`):** loaded via `jsPlugins` in `oxlint.json` with zero external
  dependencies. `vite-plus.js` resolves relative plugin paths against this package so consumers spreading `lint` or
  calling `defineLint` locate the plugin even from a workspace root without `@perfectpan/lint-config` installed locally.
  It provides `lint-config/no-conditional-undefined-spread` and `lint-config/no-orphan-colocated-test`.
- **`lint-config/no-conditional-undefined-spread`:** forbids object spreads of conditional empty-object expressions
  (`...(x === undefined ? {} : { k: x })`, `...(x !== undefined ? { k: x } : {})`) and `&&` guards comparing with
  `undefined` (`...(x !== undefined && { k: x })`). Repositories have `exactOptionalPropertyTypes` off by default, so
  internal objects should assign `T | undefined` directly instead of wrapping every optional field in a spread; at
  external or serialized boundaries that must omit `undefined` keys, call a shared `omitUndefined` helper instead.
- **`max-depth: 4`:** limits control-flow nesting (`if`, `for`, `while`, `switch`) to four levels in production files.
  Deeper nesting is refactored with early returns or extracted helpers. Disabled in test overrides.
- **`max-lines-per-function: 200` (with `skipBlankLines: true`, `skipComments: true`):** prevents multi-hundred-line
  factory closures and monolithic switch translators while leaving room for cohesive TypeScript functions, `Effect.gen`
  workflows and JSX components. Nested helper functions count toward the enclosing function, encouraging stateless
  helpers to live at module scope. Disabled in test overrides.
- **`complexity: ["error", { "max": 20, "variant": "modified" }]`:** cyclomatic complexity bounds the branching inside
  one function, which `max-depth`, `max-lines` and `max-lines-per-function` do not: a state machine can be sliced across
  files of under 400 lines and still branch a hundred ways. `variant: "modified"` counts a whole `switch` as one decision instead of one per `case`.
  A TypeScript sum type is dispatched by a flat `switch` over its discriminant in which every case returns or
  delegates; that function has as many `case`s as the type has members and still reads as a table, so the classic count
  fails it while it passes a tangle of half as many `if`s. Every `if`, loop, `catch`, ternary, `&&`, `||` and `??` still
  counts, and those are where a function gets hard to read: guards inside loops inside guards.

  20 leaves room for a function with a `switch`, a few guards and a loop or two. The rule is off in test files through
  the same override as those three rules: a test lists its cases one after another and narrows a result before
  each assertion, and those branches are what makes a scenario explicit. The floor, oxlint 1.79.0, supports `variant`;
  `test/fixtures/floors` proves the rule there with the same fixtures as the current release.

  A function with complexity over 20 is refactored first: one that branches more than that usually holds a second
  function, such as a validation, a mapping or an early return, that belongs at module scope where it can be read and
  tested on its own. A repository whose existing code has more functions over 20 than one change can refactor raises
  `max` in its own `rules` to its highest reported complexity and lowers it as functions are refactored, until it is
  back at 20 ([Raising a limit](overrides.md#raising-a-limit-for-existing-code)). The shared rule stays on: turning it
  off for one repository would remove the ceiling from every other one.

- **`promise/valid-params` is off:** it counts the arguments of any method named `then`, `catch` or `finally` without
  type information, so it reports APIs that only share the name, such as zod/mini's `z.catch(schema, fallback)`.
  TypeScript already rejects a wrong argument count on a real Promise method (TS2554), and oxlint's rule page notes
  the rule "is generally unnecessary if using TypeScript". Leaving it on forced an `oxlint-disable` comment at every
  such call.

- **`no-unsafe-type-assertion` is an error in non-test files:** unsafe `as` casts bypass the type checker in the
  same way as unparsed `unknown` values. It is off in the shared test override (tests often construct partial
  doubles or negative cases), and locked in `vite-config-policy`. Measured baseline on `agent-kit`: 66 non-test
  hits.

- **`lint-config/no-empty-object-branch` is opt-in:** it reports any conditional expression whose consequent or
  alternate is `{}` (`flag ? { id } : {}`), nudging callers to assign `T | undefined` directly on internal objects
  or pass the full literal through an `omitUndefined` / `definedFields` helper at external boundaries. It stays off
  by default so consumers enable it explicitly via `defineLint({ rules: { "lint-config/no-empty-object-branch": "error" } })`.

## File rules

Four rules constrain files rather than code: kebab-case names, at most 400 code lines, sibling source files for
colocated unit tests, and one component per component file. They keep files easy to find and short.
[Exempting paths](overrides.md#exempting-paths) shows how a repository opts directories out, for example framework
route files.

- **`unicorn/filename-case` with `kebabCase`:** one naming scheme for every source file, and no case-only renames,
  which Git misses on case-insensitive file systems. The rule checks only the part of the base name before the first
  dot, with leading and trailing `_` removed; dotfiles and files named `index` are skipped. Directory names and files
  that oxlint does not lint (Markdown, JSON, CSS) are not checked.

  A route parameter in a file name is the parameter name the code reads, usually camelCase, and the framework
  decides its syntax. The shared options therefore ignore a base name whose first dot-segment is exactly one
  parameter. The `ignore` regular expressions match the base name:

  - `^\[\[?(?:\.\.\.)?\w+\]\]?\.`: Next.js dynamic segments `[roomId].tsx`, `[...slugParts].tsx` and
    `[[...slugParts]].tsx`.
  - `^(?:\$\w*|\(\$\w+\)|\{-\$\w+\})\.`: TanStack Router, Remix and React Router parameters `$postId.tsx`,
    `$postId.edit.tsx`, `$postId_.edit.tsx` and the splat `$.tsx`, plus the optional forms `($langCode).tsx` (Remix,
    React Router) and `{-$localeCode}.tsx` (TanStack Router).

  A parameter followed by more name in the same segment is still checked, so `[id]Helper.tsx` and
  `[roomId]-panel.tsx` fail. Static segments before a parameter are checked as usual: `room.$roomId.tsx` passes and
  `roomList.$roomId.tsx` fails.

  Names that pass: `foo-bar.ts`, `foo.test.ts`, `vite.config.ts`, `index.d.ts`, `_app.tsx`, `__root.tsx`,
  `room._index.tsx`, and the route parameters above. Names that fail: `FooBar.tsx`, `useFoo.ts`, `foo_bar.ts`,
  `_myLayout.tsx`, `[id]Helper.tsx`.

- **`max-lines: 400` (with `skipBlankLines: true`, `skipComments: true`):** a file past 400 non-blank, non-comment
  lines usually holds more than one responsibility. Blank lines and comments are excluded so documentation comments
  and vertical breathing room do not push a file over the limit. Test files are exempt through an override matching
  `**/*.{test,spec}.*`, `**/__tests__/**`, `**/test/**` and `**/tests/**`, because scenario and table-driven suites
  grow long without getting harder to follow. Pure static data modules (such as i18n dictionaries) can split by domain
  or exempt their path locally.

- **`lint-config/no-orphan-colocated-test` under `src/`:** unit tests placed under
  `src/**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}` (outside `test/` and `tests/` fixture trees) must have a
  matching sibling source file with the same stem (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` or `.cjs`).
  When a source file is merged or removed during refactoring, leftover test files otherwise accumulate as orphans under
  `src/`. Cross-module and integration tests belong in the package's `test/` directory rather than `src/`.

- **`react/no-multi-comp` in `.jsx` and `.tsx` files:** a component file holds one component. The rule counts
  capitalized functions and arrow functions that return JSX, `memo` and `forwardRef` wrappers and class components;
  a component defined inside another component is not counted. Solid components are detected the same way. Test
  files are excluded, so a test can define several helper components.

  The rule exists only in oxlint's `react` plugin, and enabling a plugin, even in an override, also enables its rules
  in every category the repository turns on. Several of them report valid Solid code: `react/jsx-key` asks for keys
  that Solid does not use, and the React Compiler rules (`react/purity`, `react/refs`, `react/immutability` and
  others) assume that a component body runs on every render. On agent-trace's Solid app they report 7 errors. The
  override therefore turns off every other react rule, so it adds only `react/no-multi-comp` whatever categories the
  repository enables. `pnpm test` fails when an oxlint upgrade adds a react rule that the override does not list.

  Listing those rules by name requires **oxlint 1.79 or later**; older versions refuse to load the config with
  `Rule '…' not found in plugin 'react'`. vite-plus runs the project's own `oxlint` when one is installed and its
  bundled copy otherwise. vite-plus 0.2.x bundles an older oxlint, so install `oxlint` next to it or use vite-plus
  0.3.0 or later.

  `react/only-export-components` is a related rule with a different purpose: it keeps Vite Fast Refresh working by
  requiring that a file exporting components exports nothing else. A React and Vite repository can enable it in its
  own `.jsx`/`.tsx` override (see [Exempting paths](overrides.md#exempting-paths) for why that override lists the
  plugin).

## Format

`oxfmt.json` is the default style for new repositories. An existing repository may override the quote, semicolon
and trailing-comma options to avoid reformatting its whole history; for example agent-trace keeps `semi: false`,
`singleQuote: true` and `trailingComma: "all"`.

- `printWidth: 120`: fewer wrapped lines for TypeScript signatures and template strings.
- `trailingComma: "none"`.
- `sortPackageJson: false`: `package.json` keeps its hand-written field order.
- `ignorePatterns: ["CHANGELOG.*"]`: every consumer's release tool generates its changelog files, which nobody
  may edit by hand: Changesets writes `CHANGELOG.md` (and `@changesets/changelog-github` indents the blank lines of
  a multi-paragraph summary, so a format check fails the version pull request), and Rush writes `CHANGELOG.md` and
  `CHANGELOG.json`. Ignore paths are otherwise project-specific and stay in the consuming repository; this one is
  the same in every consumer, and with it a package that spreads `fmt` without its own patterns, including a newly
  published one, needs no setting of its own. oxfmt resolves the pattern from the config file's directory and
  matches it at any depth below a repository config that spreads `fmt`; a repository with its own patterns spreads
  `...fmt.ignorePatterns`.

## TypeScript

`tsconfig/base.json` enables `strict` plus the flags that catch real bugs under strict mode:
`noUncheckedIndexedAccess`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`,
`allowUnreachableCode: false`, `allowUnusedLabels: false` and `forceConsistentCasingInFileNames`.

`exactOptionalPropertyTypes` is off by default. It separates an absent property from one set to `undefined`, which
matters for spreads over defaults and for serialized data, but most component props and parser results pass
`undefined` through on purpose, and repositories adopting it tended to widen every optional type to `?: T | undefined`,
which defeats the flag. A repository whose code already distinguishes the two cases extends
`@perfectpan/lint-config/tsconfig/exact-optional.json` via array `extends` in its own `tsconfig.json`. `verbatimModuleSyntax` makes type-only imports explicit, so the emitted imports
match the source. `skipLibCheck` is on because type errors inside dependencies are not actionable. `target` is
`ES2022`.

Output settings (`outDir`, `rootDir`, `declaration`, `sourceMap`), `types`, `lib`, `include` and `exclude` depend on
each repository and are left to it. `bundler.json` sets `noEmit` and `allowImportingTsExtensions` because a bundler,
not `tsc`, produces the output; a library that emits declarations overrides both.

The floors in package.json's peerDependencies are the lowest versions the shared configs are proven to work with:
`test/fixtures/floors` pins them and CI installs that fixture and lints sample files with it on every run, so a floor that
stops working fails before a consumer hits it. The fixture's smoke also compares its pins against the root
peerDependencies, so raising a floor without re-pinning the fixture fails instead of leaving the floor unproven. The
fixture install runs `--no-frozen-lockfile`: pnpm's frozen check rejects a lockfile whose `file:../../..` link points at
an ancestor workspace regardless of freshness, and the exact pins in the fixture's package.json plus the
pinned-version audit make a re-resolve safe. The typescript floor is 7.0.2, not 7.0.0, because npm has no stable 7.0.0 or 7.0.1 release — only `7.0.1-rc`
prerelease.

## Unknown-data boundary check

`@perfectpan/lint-config/unknown-data` catches runtime `typeof`, `in`, and `Array.isArray` (including
`globalThis.Array.isArray`) checks on `unknown`, `any`, and unconstrained generic type parameters (`<T>`) so
external input is parsed with a schema at the boundary instead of probed ad hoc throughout business logic.

- **TypeScript 7 native compiler API backend, zero runtime dependencies:** resolves the consumer's `typescript`
  peer (`>=7.0.2`), or `@typescript/native` when a workspace keeps `typescript` 6 solely for declaration emit.
  On TS 7.1+ it uses `{sync,ast}` with `api.createSnapshot` and `snap.getConfiguredProject`; on TS 7.0 it uses
  `unstable/{sync,ast}` with `api.updateSnapshot` and `snap.getProject`, batching `getTypeAtLocation` per file.
  Error types are excluded so `typeof UndeclaredGlobal !== "undefined"` does not report as `any`.
- **Four exception classes:** `brand-guard`, `deep-freeze`, `known-union`, and `weak-collection`. Directives use
  `unknown-data-allow: <kind> -- <reason>` in line or block/JSDoc comments. Trailing same-line comments scope to
  that line; leading comments skip comment-only lines (including JSDoc) and attach to the largest AST unit starting
  on the first following code line (falling back to that line when the node is a container/declaration such as
  `import` or `class`). Text inside strings, template literal segments, regex literals, and JSX text is ignored.
- **Fail-closed directive checks:** malformed `unknown-data-allow` comments and unused valid directives are both
  reported as problems so exemptions stay accurate.
- **Measured baseline on `agent-kit`:** 56 non-test hits (55 `unknown`/`any` + 1 unconstrained `TypeParameter`).

## Duplicate detection

Two jscpd profiles ship as path-free JSON; scan roots, formats, ignore patterns, baselines and output stay in
the consuming repository, and jscpd's CLI options replace profile arrays, so an ignore list is never split
between the two.

- **`jscpd.json`, the gate:** `minLines: 6`, `minTokens: 40`, `similarity: 0.8`, `minNodes: 20`, `threshold: 0`.
  Exact clones below six lines or forty tokens are mostly getters and one-line factories, and adding function-level AST
  similarity (`similarity: 0.8`, `minNodes: 20`) catches renamed-identifier and near-miss duplicated functions without
  introducing false positives on `import` lists, parallel object literals, schemas or test files (jscpd's AST pass
  compares functions and methods only, keeping called names and operators while normalizing local names, fields and
  literals, and leaves test files out natively). The zero threshold makes any reported clone fail the run.
  `mode: "mild"` pins today's token comparison instead of relying on a future tool default, and `failOnEmpty: true`
  turns an empty scan (everything filtered by roots, formats or ignores) into a failure, so a broad ignore cannot
  silence the gate unnoticed. A comma-separated CLI ignore that happens to match every scanned file trips exactly this
  failure — that is the guard working.
- **Whole-tree `threshold: 0` over baseline or diff-scoped gating:** jscpd's README recommends gating only on new
  clones (`--baseline-from-ref origin/main --fail-on-new-clones`) with `threshold` omitted so pre-existing duplication
  does not block CI. That alternative (and custom diff-scoped wrappers) was rejected because a baseline lets existing
  clones stay indefinitely, whereas every consumer here is expected to reach 0 clones on upgrade and stay there.
- **`jscpd-audit.json`, the audit:** adds `ignoreIdentifiers: "consistent"` (token-level one-to-one renaming
  correspondence) and `ignoreLiterals: false` on top of the same floors and AST similarity, with no default threshold
  and JSON output. Token-level `ignoreIdentifiers` stays out of the whole-tree gate because it matches parallel
  non-function declarations (such as multi-field object literals, parameter lists and `import` headers) against
  themselves or unrelated structures; it remains available as a manual audit profile. The report's `kind` and `method`
  fields are the only trustworthy classifier — the console headings of a normalized run call every finding "exact". A
  reported candidate is a review candidate, not removable code: same-file overlapping windows and literal normalization
  need a behaviour comparison, and the AST pass leaves test files out in this jscpd version, so token coverage is not
  AST coverage. The semantic embedding modes stay off: they download a model or call an API this package does not
  require.

## Unused code

`knip.json` exports `treatConfigHintsAsErrors: true` and `treatTagHintsAsErrors: true`: a hint is an unresolved
question about the configuration, and a warning that never fails the run accumulates unread. It is plain data —
no runtime Knip import, no fix behaviour (Knip has fix features; this integration only analyses) — and no
`extends`: consumers spread the object into their own `knip.ts`, where `entry`, `project`, `paths`, workspaces
and exceptions stay theirs. Ordinary and production analyses answer different questions (test files keep
otherwise-unused files alive only in the ordinary run) and are run separately.

## README section policy

`readme-policy/index.js` enforces the top-level `##` section layout of `README.md` and `README.zh-CN.md`.

- **Strict `##` skeleton, unrestricted `###` subsections:** top-level `##` headings are restricted to an ordered,
  duplicate-free subsequence of `Features`, `Installation`, `Quick start`, `Usage`, `Documentation`, `Contributing`
  (required), `Acknowledgments` and `License` (required), with matching Chinese headings (`功能`, `安装`, `快速开始`,
  `用法`, `文档`, `参与贡献`, `致谢`, `许可证`). Domain compatibility lists, local cache/privacy boundaries and
  task recipes live in `###` subsections under `## Usage` (or link out to `docs/`), keeping every repository's
  README scannable without forcing artificial top-level headings.
- **Both `# Title` and HTML `<h1>` heroes accepted:** libraries and CLIs typically open with `# Title`, while visual
  apps and DevTools may open with a centered HTML logo hero (`<h1 align="center">…</h1>`). Either form satisfies the
  single top-level H1 requirement as long as it appears before the first `##` section.
- **No overlap with `doc-translations.js`:** relative link checks, heading anchors, code-block parity, tables, lists
  and `source-blob` stamps already live in `doc-translations.js`. `readme-policy` focuses strictly on top-level
  heading structure, bilingual `##` title correspondence, and targeted hints for common near-misses (`Install`,
  `Quick Start`, `Acknowledgements`, `Development`, `Docs`).
- **Zero-dependency Node ESM plus direct CLI:** matching `doc-translations.js`, the module uses only Node built-ins
  and runs either via `checkReadmePolicy()` / `runReadmePolicy()` in JS/TS repositories or directly via
  `node readme-policy/index.js` in non-JS repositories, without compiling binaries or adding runtime dependencies.
- **Justified waivers via `allowExtraSections`:** a repository with a genuine extra top-level section lists `{ en,
  zhCN?, after, reason }` explicitly so exceptions stay visible in code review instead of weakening the default set.

## Documentation translations

`doc-translations.js` checks a translated Markdown document against its source. It is the shared form of the checks
in PerfectPan/estela (a sibling `.zh-CN.md` reading copy per document, with a fixed first line) and
PerfectPan/rivus-agent (`docs/en` and `docs/zh-CN` trees), so the layout is the repository's choice through
`translationOf`.

- **A line scan, no Markdown parser:** the package has no runtime dependencies, and consumers run the check from
  root scripts that may sit outside every workspace package's install. The scan reads ATX headings, fenced code
  blocks at any indentation (fences nested in list items), pipe tables (a header row followed by a delimiter row),
  list items, and link targets (`](`, reference definitions other than footnotes, `href` and `src`) outside fences
  and code spans; a code span may wrap across the lines of one paragraph. As in CommonMark, an ordered item not
  numbered 1 does not interrupt a paragraph, so a hard-wrapped line starting with `2.` is text. The scan does not
  see setext headings, indented code blocks, tables without a leading pipe, autolinks or bare URLs; a translation
  keeps the source's Markdown form, so these are missed on both sides rather than misreported.
- **GitHub's anchors, reimplemented:** a fragment is checked against the anchors github-slugger gives the target's
  headings (lower case, punctuation removed, spaces to `-`, the first free `-1`, `-2`, … for a repeat) plus its
  `id` and `name` attributes outside code. The heading text is rendered first: code spans keep their content,
  links and images keep their text, HTML tags, `_` emphasis and backslash escapes are removed, and character
  references are decoded. Other inline forms, such as `*` inside a word, can give an anchor GitHub does not.
- **Fragments only into `.md` files:** GitHub gives every `.md` file the anchors above, so they can be computed. A
  site page's anchors and links are the site's: fumadocs, for one, takes a custom `[#id]` at the end of a heading and
  lets the site replace the slugger, and its pages link by route (`/docs/connection/cost#…`), which only the site
  maps to a file. Checking them would mean reimplementing each site's routing and anchors, so fragments into `.mdx`
  pages and site routes are left to the site.
- **Code is compared, captions are not:** a code block's body and language are copied unchanged, so a reader of
  either language runs the same code; a translated block cannot be compared at all, so drift inside it goes
  unnoticed. The rest of the info string is meta for the site that renders it, such as a `title="…"` shown above the
  block, which is a caption and is translated like one.
- **Frontmatter is metadata:** documentation sites (MDX, VitePress, Docusaurus) start a page with YAML frontmatter
  whose values, such as `title`, are translated and whose keys are the site's, so neither side's frontmatter is
  compared and a translation's header is the first line after it.
- **Structure in order, not counts:** a translation with the same number of headings but a level moved, or a code
  block edited and another dropped, says something different. The first divergence of each kind is reported with
  both line numbers.
- **Links are mapped, not copied:** a reader of a translation stays in that language, so a link to a translated
  document points to the translation, and a language switcher points back. Links to either file of the pair itself
  match either file, because switchers are written both as a link to the other language and as a self link next to
  it. Fragments are checked because translated headings change their anchors. GitHub resolves a link starting with
  `/` from the repository root, and so does the check.
- **`stamp` records the source's blob hash, not a commit:** the hash is computable for a file edited in the same
  change, compares contents only, and names the exact source text the translation was confirmed against
  (`git show <hash>`), so an update patches the translation against the source's diff instead of translating it
  again. CRLF is read as LF so a Windows checkout hashes like the stored file. The line sits in the translation
  rather than a separate record file, so two changes to different pairs never touch the same file; `--write` takes
  the pairs to record by name because recording is the act of confirming them, and it refuses a pair that fails any
  other check. In a translation with frontmatter the hash is a `source-blob` key there instead of a comment line:
  MDX does not compile HTML comments, and a comment above the frontmatter would stop it being frontmatter. A site
  whose page schema rejects unknown keys declares `source-blob`; fumadocs' default page schema, a zod `z.object`,
  strips it.

## Vite+ config policy

`vite-config-policy/` checks that a repository's Vite+ configuration still carries the shared `fmt` and `lint`
baselines instead of drifting through local overrides or stray standalone tool configs. It has no runtime
dependencies and runs on Node's built-ins alongside `./vite-plus.js`, `./tailwind/index.js` and `./shadcn/index.js`.

- **Resolved configs via `resolveConfigFromFile`, with ESM fallback:** parsing TypeScript configs by hand breaks on
  spreads, helper calls and conditional expressions. When the consumer's `vite-plus` exposes `resolveConfigFromFile`
  (`>= 1.10.0`), the checker calls it directly; otherwise (including the `0.2.4` peer floor, `1.0.0`, and rootless
  workspaces), it falls back to native ESM `import()` of the config file and unwraps/invokes its default export.
  Loading failures report a problem instead of skipping the file, so a broken config fails closed.
- **Module-load baseline snapshots:** `fmt`, `lint` and `tailwindPlugins` are cloned with `structuredClone` before any
  consumer config executes, so mutating an imported shared object in place cannot weaken the comparison baseline.
- **No standalone or unlisted lint/format configs:** standalone `.oxlintrc*`, `oxlint.config.*`, `.oxfmtrc*`,
  `oxfmt.config.*`, `.eslintrc*`, `eslint.config.*`, `.eslintignore`, `.prettierrc*`, `prettier.config.*` and
  `.prettierignore` files fail at any depth. Alternate `vite.config.{js,mjs,cjs,mts,cts}` files fail unless listed
  explicitly in `configs`, and unlisted `vite.config.ts` files (such as package build/test configs) are loaded to
  verify they define neither `lint` nor `fmt`.
- **Strict `fmt` baseline:** every key from `oxfmt.json` except `ignorePatterns` must match strictly, and no extra
  style keys (such as `singleQuote`, `semi` or `tabWidth`) are accepted. `ignorePatterns` must retain every shared
  pattern (including `CHANGELOG.*`) and reject catch-all patterns (such as `*`, `**`, `**/*`, `*.*`, `**/*.*`,
  whole source directories like `src/**` or `**/src/**`, and root-level or unprefixed extension globs covering JS/TS
  extensions or wildcards such as `*.ts` or `**/*.[jt]sx`, while allowing non-code ignores like `*.md`, `**/*.md` or
  `**/*.html`).
- **Expected `lint` baseline, additive `"error"` rules and narrow `allowOverrides`:** `lint.extends` is rejected
  (compose through `defineLint` instead). `categories`, `options`, `plugins`, leading `jsPlugins` and leading
  `overrides` (shared, plus opt-in `tailwind` and `shadcn`, validating and passing the repo's top-level `"error"`
  `no-restricted-imports` into `shadcnOverrides`) must match the baseline. Rule names normalize oxlint plugin aliases
  (`@typescript-eslint/eslint-plugin/` to `typescript/`, leading `eslint-plugin-` and `eslint/` stripped, `import-x/`
  to `import/`, `jsx-a11y-x/` and `jsx_a11y/` to `jsx-a11y/`, `react-hooks/` and `react_hooks/` to `react/`,
  `@typescript-eslint/`, `typescript-eslint/` and `typescript_eslint/` to `typescript/`, and `typescript/<name>` to
  `<name>` for baseline, locked structural, and `no-restricted-imports` rules). Top-level `lint.rules` rejects any alias
  of a baseline rule even at `"error"` severity so aliases cannot shadow or override it. Enabled (`"error"`) rules
  injected by `expected.overrides` (such as `react/no-multi-comp`, `react/forbid-elements`, `no-restricted-imports` when
  `shadcn` is enabled, and `better-tailwindcss/*` when `tailwind` is enabled) are protected in extra overrides unless
  the config matches one of the expected override configs or a matching `allowOverrides` entry. Extra top-level rules
  and other extra override rules outside `expected.rules` and the locked structural rule set must use severity `"error"`
  / `2`. Any other extra override rule needs a matching `allowOverrides` entry with a non-empty `reason`, non-catch-all
  `files` (also rejecting unprefixed or root-level single-segment extension globs such as `*.tsx`, `*.*`,
  `**/*.{jsx,tsx}` or `**/*.[jt]sx` and `**/src/**`, while allowing `*.test.ts`, `**/*.test.{ts,mts,cts,tsx}` and
  narrow paths), matching `excludeFiles` and no locked structural rules; unused rules are tracked per rule and reported
  as stale so dead waivers do not linger.
- **No silent test exclusions in `lint.ignorePatterns` / `lint.exclude`:** shared test overrides already relax
  production-only size, complexity and type-assertion rules on tests, so `lint.ignorePatterns` (and `lint.exclude`)
  rejects whole test directories (`test`, `tests`, `__tests__` at any depth, including brace and code-extension forms)
  and blanket test globs (`*.test.*`, `*.spec.*`), while allowing `fixtures`/`__snapshots__` subtrees, non-code
  extensions (`*.snap`, `*.md`), negated patterns (`!test/**`) and narrow `allowOverrides` waivers.

## Opt-in checks

### Tailwind CSS

oxlint has no Tailwind rules of its own, so these come from `eslint-plugin-better-tailwindcss` through oxlint's
`jsPlugins`. They are opt-in because only repositories with a Tailwind front end need them and the plugin; a
repository that leaves `tailwind` off neither loads nor installs it. The plugin compiles a stylesheet to learn the
theme, which is why each stylesheet is configured with its own files.

- **`no-unknown-classes`, `no-conflicting-classes`, `no-duplicate-classes`, `no-unnecessary-whitespace`,
  `enforce-canonical-classes`:** a class the theme does not define, two classes setting the same property, a repeated
  class, stray whitespace, and a longer spelling of a class that has a canonical form (`bg-[#fff]` for `bg-white`).
  Each one either does nothing or does something other than what the markup says.
- **`no-concatenated-classes`:** Tailwind finds classes by scanning source text, so a class built from fragments
  (`"text-" + tone`) generates no CSS. Write complete class strings and choose between them in code.
- **`no-restricted-classes` on literal values:** an arbitrary value containing a hex colour, a colour function
  (`rgb()`, `hsl()`, `oklch()` and the rest) or a `px`, `rem` or `em` length is reported. Such a value bypasses the
  theme, so the same colour or size drifts across files; add a token to the theme's `@theme` and use its utility.
  Arbitrary values without a literal, such as `data-[state=on]:`, `max-w-[62ch]` or `bg-(--color-brand)`, pass. It
  is on by default so that a new repository starts without literal values; a repository with many existing ones sets
  `literalValues: false` while it adds tokens.
- **Class order is not enforced:** `enforce-consistent-class-order` would rewrite most existing markup, and the
  formatter does not sort classes.

### shadcn/ui

The check is independent of `tailwind` and uses oxlint's own rules. It keeps controls in the shadcn/ui files listed
in `ui`:

- **`react/forbid-elements` outside `ui`:** the elements listed in `elements` (for example `["button"]`) may only be
  rendered by the shadcn/ui files, so focus styles, variants and accessibility fixes live in one component. The
  repository lists only the elements whose shadcn/ui component it has installed. Test files are excluded, using the
  test globs of the shared react override, which turns `react/forbid-elements` off; this override comes after it.
- **`no-restricted-imports` outside `ui`:** Radix primitives (`@radix-ui/*` and the `radix-ui` package) are imported
  only by the shadcn/ui files that wrap them. `@radix-ui/react-slot` stays allowed everywhere, because `Slot` is a
  composition helper for `asChild`, not a control. An override's `no-restricted-imports` would replace the top-level
  setting for the files it matches, so `defineLint` adds the Radix pattern to the repository's own top-level
  `no-restricted-imports` options.
- **`react/no-multi-comp` off in `ui`:** a shadcn/ui file holds a component and its parts.

### Boundaries

`@perfectpan/lint-config/boundaries` generalizes the context-first DDD architecture checks of `rivus-agent`,
`agent-kit` and `rss-summary` with zero runtime dependencies and four optional peers (`eslint-plugin-boundaries`,
`eslint-import-resolver-typescript`, `eslint` and `oxlint-plugin-eslint`). See [docs/boundaries.md](boundaries.md) for
the manifest schema and tag table.

- **Disjoint override regions sorted by scope priority and specificity:** oxlint replaces a rule's options wholesale
  when overrides overlap, so per-region rules (`no-restricted-imports`, `eslint-js/no-restricted-syntax`,
  `import/no-nodejs-modules`, `no-restricted-globals`) emit one override per distinct region glob, sorted by reverse
  `scopeOf` priority first (so a parent scope's sub-region never shadows a nested child scope), then globs before exact
  files, literal length, and fewer wildcards, with each region excluding every later region. Absent layers get
  dedicated `[context-kind]` overrides excluded from normal regions so no rule sub-region can shadow them. `defineLint`
  places boundary overrides last so earlier overrides cannot weaken them; a repository that also enables `shadcn` must
  account for regions that emit `no-restricted-imports`, because oxlint replaces the earlier `shadcn` override there.
- **Policy ordering (forbidden defaults -> allows -> targeted restrictions):** `eslint-plugin-boundaries` applies the
  last matching policy. Forbidden defaults establish fallback tags (`node-builtin`, `external-dependency`,
  `package-dependency`, `layer`, `relative-escape`, `unresolved`); allowed grants open what each scope permits;
  restrictions re-disallow specific subsets (`context-dependency`, `types-only`, workspace `layer`, `deep-import` on
  declared dependencies, `hidden` `layer`, `entry`) so each diagnostic names the exact violated rule. Directory scopes
  add `file: { isUnknown: true }` when the package registers file scopes in `boundaries/files` (`entries`, `public.ts`,
  file-level `areas`) so parent directory policies never override file-level scopes. `hidden` runs after `types-only`,
  `workspace` and `deep-import` so a hidden package in `dependsOn` always reports `[layer]`, even for type or deep
  imports.
- **Exact `exports` complement and subpath-aware `pinned`:** `deep-import` computes the exact picomatch complement
  of a target package's normalized `exports` (including nested and prefix-overlapping subpaths) instead of a single
  `!(a|b)` glob, which misses multi-segment paths such as `internal/core.js` and `util/deep.js`. `pinned` uses
  Rust-compatible regexes (no lookahead): when a region allows a more specific subpath (e.g. `@pkg/util`) but not
  `@pkg`, it blocks `^@pkg$` and the target's other declared exported subpaths explicitly.
- **Disjoint inline-type dependency nodes and `TSImportType` checks:** `boundaries/dependency-nodes` is restricted to
  `["require", "dynamic-import"]` while `boundaries/additional-dependency-nodes` splits `import`/`export` into disjoint
  type-only (including inline `import { type T }` and `export { type T }`) and value (including mixed) selectors plus
  `TSImportType` and `TSImportEqualsDeclaration`. This prevents double-matching and catches `import("node:x")` type
  queries that `import/no-nodejs-modules` misses. `pinned` likewise emits `TSImportType` syntax selectors, and
  `importNames` emits syntax selectors for namespace/default/dynamic/`TSImportType`/`export *` (plus value/require
  forms when `typeOnly: true`).
- **Custom tags via `no-restricted-globals` object entries:** oxlint accepts
  `{ globals: [{ name, message }], checkGlobalObject: true }`, letting each `GlobalsRule` attach its own `[<tag>]`
  prefix directly in the diagnostic message.
- **Plugin resolution from consumer root first:** under workspace links (`workspace:*`), this package's real path sits
  outside the consumer's `node_modules`, so plugin resolution tries `createRequire(join(manifest.root, "package.json"))`
  first and falls back to `createRequire(import.meta.url)` for pnpm peer-resolved installs.
- **Model resolutions:** `hidden` lives on `LayerRule` and accepts whole packages or `<package>/<subpath>` entries
  (forbidden even as types); `WorkspaceAccess` accepts `{ package: "*" | PackageName, subpaths?, kind? }` grants so
  pure layers can split value and type-only access per package or subpath; `LayerRule.imports` accepts `"area:<name>"`
  for package-level shared areas; `ContextRule.entry` accepts a custom facade filename or `false` (no facade);
  `LayerRule.kindGated: false` skips `[context-kind]` for layers omitted by a kind; `dynamicImportExcept` exempts
  declared loader files from `[dynamic-import]`; `{ manifest, package }` projects one workspace manifest into
  package-relative overrides (and `createCaseRunner({ perPackage: true })` runs inside each package); agent-kit
  provider packages use `PackageRule.areas` for per-service files rather than a new context kind; `source-file` rejects
  `.d.ts`/`.js`/`.jsx`/`.mjs`/`.cjs`/`.mts`/`.cts` under `src/` while keeping `.ts`/`.tsx` checked;
  `createCaseRunner` disables `typeAware`/`typeCheck` in its temporary copy because boundary rules inspect syntax and
  resolved modules, not types.
- **`vite-config-policy` with `boundaries`:** when `policy.boundaries` is set, `checkLint` and
  `missingBoundaryRules` share `diffBoundaryLint` to check `bnd.jsPlugins` presence, exact `bnd.settings` values
  (rejecting extra `boundaries/*` keys), and that `bnd.overrides` sit at the tail of `lint.overrides`, while running
  `checkExtraOverride` only on the middle local overrides so `boundaries`'s `no-restricted-imports` never collides
  with `shadcn`'s protected rule. `pnpm-workspace.yaml` discovery requires block-list `packages:` entries and fails
  closed on inline values.
- **Adoption fixes (`bundledExternal`, `ignoreFolders`, private `devDependencies`, slash keys, `[unresolved]`):**
  `PackageRule.bundledExternal` declares base npm deps carried in `package.json#dependencies` solely for inlined
  private workspaces (validated against `dependencies` and another workspace's `external`, never granting `src/`
  import access); `checkManifest(manifest, { ignoreFolders })` excludes non-library workspace folders (e.g. `apps/*`,
  `infra/*`) while rejecting declared matches and unused patterns; `"private": true` packages may back `external`
  with `devDependencies` (matching `dependsOn`); `AreaRule.path` is optional on `areas.entry` when `entries` is set;
  `lint/policies/package.js` matches package elements with `${pkgName}:?(**/)*` so context/area keys containing `/` work and uses
  `file: { path: null }` for `[unresolved]` so local escapes report `[relative-escape]`; `lint/rules/regions.js` and `scopes.js`
  expand braces and strip brace groups from literal lengths so brace-expanded layer paths cannot outrank concrete
  subpaths; `cases.js` resolves `vite-plus` from `runCwd`, `copy`, `root`, and `import.meta.url` for monorepos where
  `vite-plus` is not installed at the workspace root; `package.json#files` includes `docs` so `docs/boundaries.md`
  ships with the package.

### Path-aliased kind gating and declarative layer layouts (`v0.16.0`)

- **Path-aliased `absentLayersForKind`:** when multiple logical layers share the same normalized physical `path`
  (for example `infra` for `business` and `technical-infra` for `technical`, both at `"infra"`), `buildContextScopes`
  and `checkRootContextAreas` group by physical path instead of layer name. If any active layer in a kind claims that
  path, no `[context-kind]` absent scope is emitted; if none claims it and at least one layer at that path does not
  opt out with `kindGated: false`, one absent scope is emitted naming the physical directory.
- **Declarative `LayerLayout` and `forbidInternalIndex`:** `LayerRule.layout`, `ContextRule.layerLayouts`,
  `ContextRule.forbidInternalIndex`, and `PackageRule.forbidInternalIndex` share one matcher in
  `boundaries/layout.js`, enforced by both `checkManifest` (covering sources and colocated tests) and a dedicated
  `boundary-layout/path` oxlint JS plugin rule (`[layout]`) registered only when enabled. Using a separate rule ID
  prevents colliding with `eslint-js/no-restricted-syntax` inside per-region overrides, so invalid paths still report
  region syntax violations (such as `[clock]`) alongside `[layout]`. Manifests without layout options stay unchanged. Directory layout uses `node:path` `posix.matchesGlob` directly (no custom glob regex compiler), and `checkManifest` checks colocated test files in absent layers only when layout rules are enabled for that package. For when to choose `business`, stateless `policy`, or `technical` (`lib + infra`), see [Choosing `business`, stateless `policy`, or `technical`](boundaries.md#choosing-business-stateless-policy-or-technical).

### Opt-in cross-boundary test facade enforcement (`testBoundaries`, `v0.17.0`)

- **Off by default for backward compatibility:** `BoundaryManifest.testBoundaries` defaults to off so `boundaryLint`
  produces identical `jsPlugins`, `settings` and `overrides` for existing consumers until opted in.
- **Intra-context exemptions kept; cross-boundary facades enforced:** tests stay excluded from production
  `boundaries/dependencies` and per-region rules (keeping intra-context layer, Node built-in, external and syntax
  exemptions). When enabled, a dedicated `default: "allow"` `boundaries/dependencies` override covers colocated
  `src/**/*.{test,spec}.*`, `src/**/<testDir>/**`, package `<testDir>/**` and monorepo-root `<testDir>/**` (TS/JS
  extensions): imports into another context's private files fail `[test-boundary]` (must use `public.ts` / `index.ts`),
  and cross-package imports must use declared `exports` by package name (`[deep-import]`, `[relative-escape]`), while
  permitting test-only workspace `devDependencies` through their public entries.
- **Isolated test elements and scoped production exclusions:** registering `__test__:<package>` (and
  `__test__:__root__` in monorepos) lets `eslint-plugin-boundaries` evaluate test directories outside `src/` without
  exposing them to production imports (`__test__:` does not match `<package>:?(**/)*`). Production overrides and
  `checkManifest` expand test exclusions only to each package's `src/**/<testDir>/**`, so packages whose own folder
  matches a test directory name (e.g. `packages/test`) stay checked.

## Renovate presets

`renovate/` holds shareable Renovate presets referenced over GitHub (`github>PerfectPan/lint-config//renovate/<name>`)
so dependency-update policies live in one place rather than being duplicated across every repository's `renovate.json`:

- **`vulnerabilityAlerts.minimumReleaseAge: "2 days"`:** workspaces enforce a 1-day `minimumReleaseAge` in
  `pnpm-workspace.yaml` / `pnpm-config.json`. Renovate's default vulnerability rule bypasses release-age checks, which
  causes `pnpm install` to fail lockfile generation with `ERR_PNPM_NO_MATURE_MATCHING_VERSION` on brand-new releases.
  Waiting 2 days keeps security PRs above the 1-day pnpm floor while still bypassing the weekly schedule.
- **`vite-plus-manual` opt-in preset:** repositories that pin `vite` (`@voidzero-dev/vite-plus-core`), `vitest`, or
  other Vite+ companions in catalogs/overrides cannot merge standalone `vite-plus` bot PRs without manual alignment;
  disabling bot PRs for the release unit lets maintainers upgrade them together with `vp migrate`.
- **`lock-file-maintenance` opt-in preset:** sets `minimumReleaseAgeBehaviour: "timestamp-optional"` so
  `renovate/stability-days` does not stay pending on packages without release timestamps, and remaps the resulting
  notice to `info` so it stays off the Dependency Dashboard.
- **`matchDatasources: ["node-version"]` and `uses-with` Node inputs disabled:** Node runtime pins move deliberately
  across `.node-version`, `engines`, `devEngines.runtime`, and workflows together rather than via isolated workflow
  PRs; `github-actions` `uses-with` entries for `node` and `actions/node-versions` are disabled in a separate rule
  (since Renovate ANDs `match*` selectors on one rule) because `actions/setup-node` resolves `actions/node-versions`
  via the `github-releases` datasource rather than the `node-version` datasource.
- **`overrides` majors disabled:** `major` updates on `overrides`, `pnpm.overrides`, and
  `pnpm-workspace.overrides` are disabled because security-floor overrides patch within a major; forcing a new major
  onto transitive callers can break them.
