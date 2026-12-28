import { allowed, fresh, rejects, type Case } from "@perfectpan/lint-config/boundaries";

export const cases: Case[] = [
  // layer
  rejects(
    "domain cannot import application",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'export { placeOrder } from "../../application/place-order.js";',
    "layer"
  ),
  allowed(
    "application imports its domain",
    "packages/app",
    fresh("src/orders/application/x.ts"),
    'export { orderTag } from "../domain/order/order.js";'
  ),
  rejects(
    "domain hides @fixture/port even as type",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'import type { PortHandle } from "@fixture/port"; export type Handle = PortHandle;',
    "layer"
  ),
  rejects(
    "domain hides @fixture/port as value",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'export { portValue } from "@fixture/port";',
    "layer"
  ),
  rejects(
    "domain hides @fixture/port even on non-exported subpath",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'export { portValue } from "@fixture/port/internal.js";',
    "layer"
  ),
  rejects(
    "lib workspace allowlist rejects @fixture/port",
    "packages/app",
    fresh("src/orders/lib/x.ts"),
    'export { portValue } from "@fixture/port";',
    "layer"
  ),
  rejects(
    "entry cannot import shared lib area",
    "packages/app",
    "src/index.ts",
    'export { sharedHelper } from "./lib/helper.js";',
    "layer"
  ),
  allowed(
    "bootstrap imports context:orders",
    "packages/app",
    fresh("src/bootstrap/x.ts"),
    'export { placeOrder } from "../orders/public.js";'
  ),
  allowed(
    "shell imports declared localImports target",
    "packages/app",
    "src/shell.ts",
    'export { wireTag as secondWire } from "./bootstrap/wire.js";'
  ),
  rejects(
    "shell rejects undeclared local import",
    "packages/app",
    "src/shell.ts",
    'export { sharedHelper } from "./lib/helper.js";',
    "layer"
  ),

  // relative-escape & unresolved
  rejects(
    "relative import cannot leave package",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { kitValue } from "../../../../kit/src/index.js";',
    "relative-escape"
  ),
  allowed(
    "relative import stays inside package",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { repoTag } from "./repo.js";'
  ),
  rejects(
    "unresolved relative import fails",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { missing } from "./does-not-exist.js";',
    "unresolved"
  ),

  // external-dependency
  rejects(
    "undeclared npm package rejected",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { chunk } from "lodash";',
    "external-dependency"
  ),
  rejects(
    "domain cannot import npm packages",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'export { helper } from "fake-util";',
    "external-dependency"
  ),
  allowed(
    "infra may import allowed npm package",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { helper } from "fake-util";'
  ),

  // package-dependency (including Dependency.from and provider areas)
  rejects(
    "undeclared workspace dependency rejected",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { providerId } from "@fixture/provider-demo/hooks";',
    "package-dependency"
  ),
  rejects(
    "self-import by package name rejected",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { mainTag } from "@fixture/app";',
    "package-dependency"
  ),
  rejects(
    "undeclared workspace package deep import reports package-dependency, not deep-import",
    "packages/kit",
    fresh("src/internal/x.ts"),
    'export { portValue } from "@fixture/port/internal.js";',
    "package-dependency"
  ),
  rejects(
    "self deep import reports package-dependency, not deep-import",
    "packages/kit",
    fresh("src/internal/x.ts"),
    'export { kitValue } from "@fixture/kit/internal/core.js";',
    ["package-dependency", "pinned"]
  ),
  rejects(
    "@fixture/kit/spi rejected outside Dependency.from",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { kitSpi } from "@fixture/kit/spi";',
    "package-dependency",
    "pinned"
  ),
  allowed(
    "@fixture/kit/spi allowed inside Dependency.from",
    "packages/app",
    fresh("src/bootstrap/x.ts"),
    'export { kitSpi } from "@fixture/kit/spi";'
  ),
  allowed(
    "provider area imports allowed SPI subpath",
    "packages/provider-demo",
    "src/hooks.ts",
    'export { kitSpi } from "@fixture/kit/spi";'
  ),

  // deep-import
  rejects(
    "deep import into non-exported subpath rejected",
    "packages/app",
    fresh("src/bootstrap/x.ts"),
    'export { kitValue } from "@fixture/kit/internal/core.js";',
    "deep-import"
  ),
  rejects(
    "deep import below exported subpath rejected",
    "packages/app",
    fresh("src/bootstrap/x.ts"),
    'export { kitUtil } from "@fixture/kit/util/deep.js";',
    "deep-import"
  ),
  rejects(
    "deep import into root-context package rejected",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { workerValue } from "@fixture/ext-demo/worker/run.js";',
    "deep-import"
  ),
  allowed(
    "declared subpath import allowed",
    "packages/app",
    fresh("src/bootstrap/x.ts"),
    'export { kitUtil } from "@fixture/kit/util";'
  ),

  // types-only (Dependency.kind, exports type, workspace: "types", ContextRule.dependsOn kind: "type", upstream: "type")
  rejects(
    "Dependency kind: type rejects value import",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { workerValue } from "@fixture/ext-demo";',
    "types-only"
  ),
  allowed(
    "Dependency kind: type allows import type",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'import type { workerValue } from "@fixture/ext-demo"; export type W = typeof workerValue;'
  ),
  rejects(
    "exports type subpath rejects value import",
    "packages/app",
    fresh("src/bootstrap/x.ts"),
    'export { KitContract } from "@fixture/kit/types";',
    "types-only"
  ),
  allowed(
    "exports type subpath allows inline type import",
    "packages/app",
    fresh("src/bootstrap/x.ts"),
    'import { type KitContract } from "@fixture/kit/types"; export type K = KitContract;'
  ),
  rejects(
    "workspace: types rejects value import in domain",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'export { kitValue } from "@fixture/kit";',
    ["pinned", "types-only"]
  ),
  allowed(
    "workspace: types allows type import of @fixture/kit/types in domain",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'import type { KitContract } from "@fixture/kit/types"; export type K = KitContract;'
  ),
  rejects(
    "ContextRule dependsOn kind: type rejects value import in application",
    "packages/app",
    fresh("src/orders/application/x.ts"),
    'export { auditTag } from "../../audit/public.js";',
    "types-only"
  ),
  allowed(
    "ContextRule dependsOn kind: type allows inline type re-export",
    "packages/app",
    fresh("src/orders/application/x.ts"),
    'export { type AuditEntry } from "../../audit/public.js";'
  ),
  rejects(
    "LayerRule upstream: type rejects value import in domain",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'export { billingValue } from "../../../billing/public.js";',
    "types-only"
  ),
  rejects(
    "mixed inline type/value import counts as value",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'import { type Invoice, billingValue } from "../../../billing/public.js"; void billingValue; export type I = Invoice;',
    "types-only"
  ),
  allowed(
    "LayerRule upstream: type allows type import in domain",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'import type { Invoice } from "../../../billing/public.js"; export type I = Invoice;'
  ),

  // context-dependency
  rejects(
    "context cannot import undeclared sibling context public.ts",
    "packages/app",
    fresh("src/billing/application/x.ts"),
    'export { placeOrder } from "../../orders/public.js";',
    "context-dependency"
  ),
  allowed(
    "context imports declared sibling context public.ts",
    "packages/app",
    fresh("src/orders/application/x.ts"),
    'export { billingValue } from "../../billing/public.js";'
  ),
  allowed(
    "nested technical context imports declared business context",
    "packages/app",
    fresh("src/integrations/feed/infra/x.ts"),
    'export { billingValue } from "../../../billing/public.js";'
  ),

  // entry
  rejects(
    "internal file cannot import package entry",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { wireTag } from "../../index.js";',
    "entry"
  ),
  rejects(
    "extension responsibility cannot import root entry",
    "packages/ext-demo",
    fresh("src/worker/x.ts"),
    'export { workerValue } from "../index.js";',
    "entry"
  ),
  rejects(
    "provider area cannot import sibling entry file",
    "packages/provider-demo",
    "src/usage.ts",
    'export { providerId as hookId } from "./hooks.js";',
    "entry"
  ),

  // node-builtin (also proves boundary override wins over earlier local override turning import/no-nodejs-modules off)
  rejects(
    "domain cannot import node:fs despite earlier override",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'export { readFileSync } from "node:fs";',
    "node-builtin"
  ),
  rejects(
    "domain cannot query node:fs type",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    'export type FileStats = import("node:fs").Stats;',
    "node-builtin"
  ),
  rejects(
    "entry inside nodeBuiltins: true src area still rejects node:fs type query",
    "packages/port",
    "src/index.ts",
    'export type FileStats = import("node:fs").Stats;',
    "node-builtin"
  ),
  allowed(
    "infra may import node:fs",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { readFileSync } from "node:fs";'
  ),
  allowed(
    "infra may query node:fs type",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export type FileStats = import("node:fs").Stats;'
  ),

  // pinned (including generalized subpath pin exception)
  rejects(
    "pinned fake-sdk rejected outside orders/infra",
    "packages/app",
    fresh("src/billing/application/x.ts"),
    'export { client } from "fake-sdk";',
    ["external-dependency", "pinned"]
  ),
  rejects(
    "pinned fake-sdk TSImportType rejected outside orders/infra",
    "packages/app",
    fresh("src/orders/application/x.ts"),
    'export type Client = import("fake-sdk").Client;',
    ["external-dependency", "pinned"]
  ),
  allowed(
    "pinned fake-sdk allowed in orders/infra",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { client } from "fake-sdk";'
  ),
  allowed(
    "pinned subpath @fixture/kit/util allowed in orders/infra",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { kitUtil } from "@fixture/kit/util";'
  ),
  rejects(
    "pinned @fixture/kit root still rejected in orders/infra when only /util is allowed",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export { kitValue } from "@fixture/kit";',
    "pinned"
  ),
  rejects(
    "pinned @fixture/kit/types rejected in orders/infra when only /util is allowed",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'import type { KitContract } from "@fixture/kit/types"; export type K = KitContract;',
    "pinned"
  ),
  allowed(
    "pinned @fixture/kit root allowed in bootstrap",
    "packages/app",
    fresh("src/bootstrap/x.ts"),
    'export { kitValue } from "@fixture/kit";'
  ),

  // import-name & custom tag names-type (typeOnly: true)
  allowed(
    "importNames allows listed name in lib",
    "packages/app",
    fresh("src/orders/lib/x.ts"),
    'export { Allowed } from "fake-names";'
  ),
  rejects(
    "importNames rejects unlisted name in lib",
    "packages/app",
    fresh("src/orders/lib/x.ts"),
    'export { Forbidden } from "fake-names";',
    "import-name"
  ),
  rejects(
    "nested child layer adapters keeps importNames even under parent domain cross-exempt path",
    "packages/app",
    fresh("src/orders/domain/cross-exempt/adapters/x.ts"),
    'export { Forbidden } from "fake-names";',
    "import-name"
  ),
  rejects(
    "importNames rejects namespace import",
    "packages/app",
    fresh("src/orders/lib/x.ts"),
    'import * as Names from "fake-names"; export const n = Names;',
    "import-name"
  ),
  rejects(
    "importNames rejects dynamic import",
    "packages/app",
    fresh("src/orders/lib/x.ts"),
    'export const load = () => import("fake-names");',
    "import-name"
  ),
  allowed(
    "typeOnly importNames allows import type",
    "packages/app",
    fresh("src/lib/x.ts"),
    'import type { AllowedType } from "fake-names"; export type T = AllowedType;'
  ),
  allowed(
    "typeOnly importNames allows inline type import",
    "packages/app",
    fresh("src/lib/x.ts"),
    'import { type AllowedType } from "fake-names"; export type T = AllowedType;'
  ),
  rejects(
    "typeOnly importNames rejects value import",
    "packages/app",
    fresh("src/lib/x.ts"),
    'import { AllowedType } from "fake-names"; export type T = AllowedType;',
    "names-type"
  ),
  rejects(
    "typeOnly importNames rejects mixed import",
    "packages/app",
    fresh("src/lib/x.ts"),
    'import { type AllowedType, Other } from "fake-names"; void Other; export type T = AllowedType;',
    "names-type"
  ),

  // context-kind
  rejects(
    "technical context rejects domain/",
    "packages/app",
    fresh("src/integrations/feed/domain/x.ts"),
    "export const bad = 1;",
    "context-kind"
  ),
  rejects(
    "technical context rejects application/",
    "packages/app",
    fresh("src/integrations/feed/application/x.ts"),
    "export const bad = 1;",
    "context-kind"
  ),
  rejects(
    "extension context rejects infra/ at root",
    "packages/ext-demo",
    fresh("src/infra/x.ts"),
    "export const bad = 1;",
    "context-kind"
  ),
  rejects(
    "extension context rejects domain/ nested in responsibility dir",
    "packages/ext-demo",
    fresh("src/worker/domain/x.ts"),
    "export const bad = 1;",
    "context-kind"
  ),
  rejects(
    "extension context rejects domain/ even under cross-directory exempt glob",
    "packages/ext-demo",
    fresh("src/worker/domain/cross-exempt/x.ts"),
    "export const bad = 1;",
    "context-kind"
  ),
  rejects(
    "extension context rejects domain/ nested inside cross-directory exempt glob",
    "packages/ext-demo",
    fresh("src/worker/cross-exempt/domain/x.ts"),
    "export const bad = 1;",
    "context-kind"
  ),
  rejects(
    "extension context rejects root domain/ under cross-directory exempt glob",
    "packages/ext-demo",
    fresh("src/domain/cross-exempt/x.ts"),
    "export const bad = 1;",
    "context-kind"
  ),
  allowed(
    "extension context allows responsibility directory",
    "packages/ext-demo",
    fresh("src/worker/x.ts"),
    "export const ok = 1;"
  ),

  // undeclared-source
  rejects(
    "undeclared directory under app src/ fails",
    "packages/app",
    fresh("src/rogue/x.ts"),
    "export const rogue = 1;",
    "undeclared-source"
  ),
  rejects(
    "loose file beside extension root entry fails",
    "packages/ext-demo",
    "src/loose.ts",
    "export const loose = 1;",
    "undeclared-source"
  ),

  // entry-purity & entry-export
  allowed(
    "pure entry allows named re-export",
    "packages/app",
    "src/index.ts",
    'export { wireTag as secondWire } from "./bootstrap/wire.js";'
  ),
  rejects(
    "pure entry rejects local declaration",
    "packages/app",
    "src/index.ts",
    "export const local = 1;",
    "entry-purity"
  ),
  rejects(
    "pure entry without areas.entry rejects local declaration",
    "packages/ext-demo",
    "src/index.ts",
    "export const local = 1;",
    "entry-purity"
  ),
  rejects(
    "pure entry rejects import statement",
    "packages/app",
    "src/index.ts",
    'import { wireTag as imported } from "./bootstrap/wire.js"; void imported;',
    "entry-purity"
  ),
  rejects(
    "pure entry rejects export *",
    "packages/app",
    "src/index.ts",
    'export * from "./bootstrap/wire.js";',
    "entry-export"
  ),
  rejects(
    "non-pure entry with default exportStar: false rejects export *",
    "packages/app",
    "src/main.ts",
    'export * from "./bootstrap/wire.js";',
    "entry-export"
  ),
  allowed("entry with exportStar: true allows export *", "packages/port", "src/index.ts", 'export * from "./port.js";'),

  // dynamic-import
  rejects(
    "computed dynamic import rejected",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    "export const load = (spec: string): Promise<unknown> => import(spec);",
    "dynamic-import"
  ),
  allowed(
    "literal dynamic import allowed",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    'export const load = (): Promise<unknown> => import("./repo.js");'
  ),

  // source-file
  rejects(
    ".js file under src/ rejected without spurious region diagnostics",
    "packages/app",
    fresh("src/orders/domain/order/x.ts", "js"),
    'export { readFileSync } from "node:fs";',
    "source-file"
  ),
  rejects(
    ".d.ts file under src/ rejected",
    "packages/app",
    fresh("src/orders/domain/order/x.ts", "d.ts"),
    "export declare const dtsFile: number;",
    "source-file"
  ),

  // repository syntax tag (no-new-date) + in.except
  rejects(
    "syntax rule rejects new Date() in domain",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    "export const now = (): Date => new Date();",
    "no-new-date"
  ),
  rejects(
    "syntax rule rejects new Date() in application",
    "packages/app",
    fresh("src/orders/application/x.ts"),
    "export const now = (): Date => new Date();",
    "no-new-date"
  ),
  allowed(
    "syntax rule except allows new Date() in exempt folder",
    "packages/app",
    fresh("src/orders/application/exempt/x.ts"),
    "export const now = (): Date => new Date();"
  ),
  allowed(
    "syntax rule cross-directory except allows new Date() in application",
    "packages/app",
    fresh("src/orders/application/cross-exempt/x.ts"),
    "export const now = (): Date => new Date();"
  ),
  rejects(
    "syntax rule cross-directory except preserves owning layer rules",
    "packages/app",
    fresh("src/orders/application/cross-exempt/x.ts"),
    'export { readFileSync } from "node:fs";',
    "node-builtin"
  ),
  allowed(
    "syntax rule leaves infra alone",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    "export const now = (): Date => new Date();"
  ),

  // repository globals tag (domain-global)
  rejects(
    "globals rule rejects process in domain",
    "packages/app",
    fresh("src/orders/domain/order/x.ts"),
    "export const pid = process.pid;",
    "domain-global"
  ),
  rejects(
    "globals rule rejects Buffer via globalThis in adapters",
    "packages/app",
    fresh("src/orders/domain/order/adapters/x.ts"),
    "export const buf = globalThis.Buffer;",
    "domain-global"
  ),
  allowed(
    "globals rule allows process in infra",
    "packages/app",
    fresh("src/orders/infra/x.ts"),
    "export const pid = process.pid;"
  )
];
