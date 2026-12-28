import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const TEST_FILE_RE = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const EQUALITY_OPERATORS = new Set(["===", "!==", "==", "!="]);
const WRAPPED_EXPRESSION_TYPES = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion"
]);

const CONDITIONAL_SPREAD_MESSAGE =
  "Avoid conditional object spread to omit undefined keys. Assign `T | undefined` directly on internal objects, or use a shared `omitUndefined` helper at serialized/external boundaries.";
const EMPTY_OBJECT_BRANCH_MESSAGE =
  "Avoid conditional expressions with an empty-object branch. Assign `T | undefined` directly on internal objects, or pass the full literal through an `omitUndefined` / `definedFields` helper at external boundaries.";

function unwrapExpression(node) {
  let current = node;
  while (current && WRAPPED_EXPRESSION_TYPES.has(current.type)) {
    current = current.expression;
  }
  return current;
}

function isUndefinedLiteral(node) {
  const expr = unwrapExpression(node);
  if (!expr) {
    return false;
  }
  return (
    (expr.type === "Identifier" && expr.name === "undefined") ||
    (expr.type === "UnaryExpression" && expr.operator === "void")
  );
}

function isTypeofUndefinedComparison(left, right) {
  const isTypeof = (n) => n?.type === "UnaryExpression" && n.operator === "typeof";
  const isUndefinedString = (n) => n?.type === "Literal" && n.value === "undefined";
  return (isTypeof(left) && isUndefinedString(right)) || (isTypeof(right) && isUndefinedString(left));
}

function comparesWithUndefined(node) {
  const expr = unwrapExpression(node);
  if (!expr || expr.type !== "BinaryExpression" || !EQUALITY_OPERATORS.has(expr.operator)) {
    return false;
  }
  const left = unwrapExpression(expr.left);
  const right = unwrapExpression(expr.right);
  return isUndefinedLiteral(left) || isUndefinedLiteral(right) || isTypeofUndefinedComparison(left, right);
}

function isObjectExpression(node) {
  return unwrapExpression(node)?.type === "ObjectExpression";
}

function isEmptyObjectExpression(node) {
  const expr = unwrapExpression(node);
  return expr?.type === "ObjectExpression" && expr.properties.length === 0;
}

export default {
  meta: {
    name: "lint-config"
  },
  rules: {
    "no-conditional-undefined-spread": {
      meta: {
        type: "suggestion",
        docs: {
          description: "Disallow conditional empty-object spreads used to omit undefined properties."
        }
      },
      create(context) {
        return {
          "ObjectExpression > SpreadElement"(spread) {
            const arg = unwrapExpression(spread.argument);
            if (!arg) {
              return;
            }
            if (arg.type === "ConditionalExpression") {
              if (!comparesWithUndefined(arg.test)) {
                return;
              }
              const consequentEmpty = isEmptyObjectExpression(arg.consequent);
              const alternateEmpty = isEmptyObjectExpression(arg.alternate);
              if (
                (consequentEmpty && isObjectExpression(arg.alternate)) ||
                (alternateEmpty && isObjectExpression(arg.consequent))
              ) {
                context.report({ node: arg, message: CONDITIONAL_SPREAD_MESSAGE });
              }
              return;
            }
            if (
              arg.type === "LogicalExpression" &&
              arg.operator === "&&" &&
              isObjectExpression(arg.right) &&
              comparesWithUndefined(arg.left)
            ) {
              context.report({ node: arg, message: CONDITIONAL_SPREAD_MESSAGE });
            }
          }
        };
      }
    },
    "no-empty-object-branch": {
      meta: {
        type: "suggestion",
        docs: {
          description: "Disallow conditional expressions with an empty-object branch."
        }
      },
      create(context) {
        return {
          ConditionalExpression(node) {
            if (isEmptyObjectExpression(node.consequent) || isEmptyObjectExpression(node.alternate)) {
              context.report({ node, message: EMPTY_OBJECT_BRANCH_MESSAGE });
            }
          }
        };
      }
    },
    "no-orphan-colocated-test": {
      meta: {
        type: "problem",
        docs: {
          description: "Require colocated unit test files under src/ to have a matching sibling source file."
        }
      },
      create(context) {
        return {
          Program(node) {
            const filename = context.filename ?? context.getFilename?.();
            if (!filename || filename === "<input>") {
              return;
            }
            const base = basename(filename);
            if (!TEST_FILE_RE.test(base)) {
              return;
            }
            const stem = base.replace(TEST_FILE_RE, "");
            const dir = dirname(filename);
            if (!SOURCE_EXTENSIONS.some((ext) => existsSync(join(dir, `${stem}${ext}`)))) {
              context.report({
                node,
                message: `Orphan colocated test "${base}" has no sibling source file "${stem}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}". Merge it into the target file's test or move cross-module/integration tests into the package's test/ directory.`
              });
            }
          }
        };
      }
    }
  }
};
