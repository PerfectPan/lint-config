import { allowed, fresh, rejects, type Case } from "@perfectpan/lint-config/boundaries";

export const dependencyCases: Case[] = [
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
  )
];
