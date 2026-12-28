/**
 * Disjoint import/export selectors so inline `type` specifiers (`import { type Foo } from "x"`) count as type-only
 * while mixed imports (`import { type Foo, bar } from "x"`) remain value dependencies. Paired with
 * `boundaries/dependency-nodes: ["require", "dynamic-import"]` to avoid double-matching default nodes.
 */
export const INLINE_TYPE_IMPORT =
  "ImportDeclaration:has(> ImportSpecifier):not(:has(> ImportSpecifier[importKind!='type'])):not(:has(> ImportDefaultSpecifier)):not(:has(> ImportNamespaceSpecifier))";
export const INLINE_TYPE_EXPORT =
  "ExportNamedDeclaration:has(> ExportSpecifier):not(:has(> ExportSpecifier[exportKind!='type']))";

export const ADDITIONAL_DEPENDENCY_NODES = [
  {
    selector: `ImportDeclaration[importKind='type'] > Literal , ${INLINE_TYPE_IMPORT} > Literal`,
    kind: "type",
    name: "import"
  },
  {
    selector: `ImportDeclaration[importKind!='type']:not(${INLINE_TYPE_IMPORT}) > Literal`,
    kind: "value",
    name: "import"
  },
  {
    selector: `ExportNamedDeclaration[exportKind='type'] > Literal , ${INLINE_TYPE_EXPORT} > Literal , ExportAllDeclaration[exportKind='type'] > Literal`,
    kind: "type",
    name: "export"
  },
  {
    selector: `ExportNamedDeclaration[exportKind!='type']:not(${INLINE_TYPE_EXPORT}) > Literal , ExportAllDeclaration[exportKind!='type'] > Literal`,
    kind: "value",
    name: "export"
  },
  { selector: "TSImportType > Literal", kind: "type", name: "import-type" },
  {
    selector: "TSImportEqualsDeclaration[importKind='type'] > TSExternalModuleReference > Literal",
    kind: "type",
    name: "import-equals"
  },
  {
    selector: "TSImportEqualsDeclaration[importKind!='type'] > TSExternalModuleReference > Literal",
    kind: "value",
    name: "import-equals"
  }
];
