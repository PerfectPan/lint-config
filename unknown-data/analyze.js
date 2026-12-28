const ALLOW_PREFIX_RE = /^unknown-data-allow(?=$|[\s:])/u;
const ALLOW_VALID_RE =
  /^unknown-data-allow:\s*(brand-guard|deep-freeze|known-union|weak-collection)\s+--\s+(\S[\s\S]*)$/u;
const ALLOW_FORMAT = "unknown-data-allow: <brand-guard|deep-freeze|known-union|weak-collection> -- <reason>";

const NON_UNIT_KIND_NAMES = [
  "SourceFile",
  "ModuleDeclaration",
  "ModuleBlock",
  "ClassDeclaration",
  "ClassExpression",
  "InterfaceDeclaration",
  "TypeAliasDeclaration",
  "EnumDeclaration",
  "ImportDeclaration",
  "ExportDeclaration",
  "Block",
  "CaseBlock"
];

const LITERAL_KIND_NAMES = [
  "StringLiteral",
  "RegularExpressionLiteral",
  "NoSubstitutionTemplateLiteral",
  "TemplateHead",
  "TemplateMiddle",
  "TemplateTail",
  "JsxText"
];

function buildKindSet(SyntaxKind, names) {
  const kinds = new Set();
  for (const name of names) {
    const value = SyntaxKind[name];
    if (typeof value === "number") {
      kinds.add(value);
    }
  }
  return kinds;
}

function unwrapParens(node, SyntaxKind) {
  let current = node;
  while (current && current.kind === SyntaxKind.ParenthesizedExpression) {
    current = current.expression;
  }
  return current;
}

function isArrayIsArray(expr, SyntaxKind) {
  const target = unwrapParens(expr, SyntaxKind);
  if (!target || target.kind !== SyntaxKind.PropertyAccessExpression || target.name.text !== "isArray") {
    return false;
  }
  const owner = unwrapParens(target.expression, SyntaxKind);
  if (!owner) {
    return false;
  }
  if (owner.kind === SyntaxKind.Identifier && owner.text === "Array") {
    return true;
  }
  return (
    owner.kind === SyntaxKind.PropertyAccessExpression &&
    owner.name.text === "Array" &&
    unwrapParens(owner.expression, SyntaxKind)?.kind === SyntaxKind.Identifier &&
    unwrapParens(owner.expression, SyntaxKind)?.text === "globalThis"
  );
}

function recordUnit(node, sf, unitsByStartLine) {
  const start = node.getStart(sf);
  const end = node.getEnd();
  const line = sf.getLineAndCharacterOfPosition(start).line + 1;
  const prev = unitsByStartLine.get(line);
  if (!prev || end - start > prev.end - prev.start) {
    unitsByStartLine.set(line, { start, end });
  }
}

function collectAstInfo(sf, SyntaxKind) {
  const nonUnitKinds = buildKindSet(SyntaxKind, NON_UNIT_KIND_NAMES);
  const literalKinds = buildKindSet(SyntaxKind, LITERAL_KIND_NAMES);
  const literalSpans = [];
  const ignoredBracePositions = new Set();
  const unitsByStartLine = new Map();
  const candidates = [];

  function visit(node) {
    if (literalKinds.has(node.kind)) {
      literalSpans.push([node.getStart(sf), node.getEnd()]);
    }
    if (node.kind === SyntaxKind.JsxExpression && !node.expression) {
      ignoredBracePositions.add(node.getStart(sf));
      ignoredBracePositions.add(node.getEnd() - 1);
      return;
    }
    if (!nonUnitKinds.has(node.kind)) {
      recordUnit(node, sf, unitsByStartLine);
    }
    if (node.kind === SyntaxKind.TypeOfExpression) {
      candidates.push({ kind: "typeof", node, target: node.expression });
    } else if (node.kind === SyntaxKind.BinaryExpression && node.operatorToken.kind === SyntaxKind.InKeyword) {
      candidates.push({ kind: "in", node, target: node.right });
    } else if (
      node.kind === SyntaxKind.CallExpression &&
      node.arguments.length > 0 &&
      isArrayIsArray(node.expression, SyntaxKind)
    ) {
      candidates.push({ kind: "Array.isArray", node, target: node.arguments[0] });
    }
    node.forEachChild(visit);
  }

  sf.forEachChild(visit);
  return { literalSpans, ignoredBracePositions, unitsByStartLine, candidates };
}

function parseAllowLine(rawBody, rel, line, col, trailing, commentStartLine, endLine, problems) {
  const body = rawBody.trim();
  if (!ALLOW_PREFIX_RE.test(body)) {
    return undefined;
  }
  const match = ALLOW_VALID_RE.exec(body);
  if (!match) {
    problems.push(`${rel}:${line}:${col}: invalid unknown-data-allow comment; expected "${ALLOW_FORMAT}"`);
    return undefined;
  }
  return {
    kind: match[1],
    line,
    col,
    trailing,
    commentStartLine,
    endLine,
    used: false,
    scope: undefined
  };
}

function parseBlockComment(text, startIdx, endIdx, startLine, startCol, trailing, endLine, rel, problems, directives) {
  const lines = text.slice(startIdx, endIdx).split("\n");
  for (let offset = 0; offset < lines.length; offset += 1) {
    const raw = lines[offset].replace(/\r$/u, "");
    const leadingWs = raw.length - raw.trimStart().length;
    const cleaned = raw
      .trimStart()
      .replace(/^\*\s?/u, "")
      .trim();
    const line = startLine + offset;
    const col = offset === 0 ? startCol : leadingWs + 1;
    const parsed = parseAllowLine(cleaned, rel, line, col, trailing, startLine, endLine, problems);
    if (parsed) {
      directives.push(parsed);
    }
  }
}

function advanceState(ch, state, codeLines) {
  if (ch === "\n") {
    state.line += 1;
    state.col = 1;
  } else {
    if (codeLines && ch !== " " && ch !== "\t" && ch !== "\r") {
      codeLines.add(state.line);
    }
    state.col += 1;
  }
  state.i += 1;
}

function scanSpan(text, end, state, codeLines) {
  const limit = Math.min(end, text.length);
  while (state.i < limit) {
    advanceState(text[state.i], state, codeLines);
  }
}

function consumeComment(text, isBlock, state, codeLines, rel, problems, directives) {
  const startLine = state.line;
  const startCol = state.col;
  const trailing = codeLines.has(startLine);
  const bodyStart = state.i + 2;
  state.i += 2;
  state.col += 2;

  if (!isBlock) {
    while (state.i < text.length && text[state.i] !== "\n") {
      state.i += 1;
      state.col += 1;
    }
    const parsed = parseAllowLine(
      text.slice(bodyStart, state.i).replace(/\r$/u, ""),
      rel,
      startLine,
      startCol,
      trailing,
      startLine,
      startLine,
      problems
    );
    if (parsed) {
      directives.push(parsed);
    }
    return;
  }

  let bodyEnd = text.length;
  while (state.i < text.length) {
    if (text[state.i] === "*" && text[state.i + 1] === "/") {
      bodyEnd = state.i;
      state.i += 2;
      state.col += 2;
      break;
    }
    advanceState(text[state.i], state, undefined);
  }
  parseBlockComment(text, bodyStart, bodyEnd, startLine, startCol, trailing, state.line, rel, problems, directives);
}

function scanComments(text, literalSpans, ignoredBracePositions, rel, problems) {
  const codeLines = new Set();
  const directives = [];
  const state = { i: 0, line: 1, col: 1 };
  let spanIdx = 0;

  while (state.i < text.length) {
    while (spanIdx < literalSpans.length && literalSpans[spanIdx][1] <= state.i) {
      spanIdx += 1;
    }
    const span = literalSpans[spanIdx];
    if (span && state.i >= span[0] && state.i < span[1]) {
      scanSpan(text, span[1], state, codeLines);
      spanIdx += 1;
      continue;
    }
    const ch = text[state.i];
    const next = text[state.i + 1];
    if (ch === "/" && (next === "/" || next === "*")) {
      consumeComment(text, next === "*", state, codeLines, rel, problems, directives);
    } else {
      advanceState(ch, state, ignoredBracePositions.has(state.i) ? undefined : codeLines);
    }
  }

  return { codeLines, directives };
}

function resolveDirectiveScopes(directives, codeLines, unitsByStartLine) {
  const sortedCodeLines = [...codeLines].sort((a, b) => a - b);
  for (const directive of directives) {
    if (directive.trailing) {
      directive.scope = { type: "line", line: directive.commentStartLine };
      continue;
    }
    const targetLine = sortedCodeLines.find((line) => line >= directive.endLine);
    if (targetLine === undefined) {
      directive.scope = { type: "line", line: -1 };
      continue;
    }
    const unit = unitsByStartLine.get(targetLine);
    directive.scope = unit ? { type: "range", start: unit.start, end: unit.end } : { type: "line", line: targetLine };
  }
}

function scopeCovers(scope, pos, line) {
  if (scope.type === "line") {
    return scope.line === line;
  }
  return pos >= scope.start && pos < scope.end;
}

export function analyzeSourceFile(sf, rel, SyntaxKind, classifyTargets) {
  const problems = [];
  let exempted = 0;

  const { literalSpans, ignoredBracePositions, unitsByStartLine, candidates } = collectAstInfo(sf, SyntaxKind);
  const { codeLines, directives } = scanComments(sf.text, literalSpans, ignoredBracePositions, rel, problems);
  resolveDirectiveScopes(directives, codeLines, unitsByStartLine);

  const labels = candidates.length > 0 ? classifyTargets(candidates.map((c) => c.target)) : [];

  for (let idx = 0; idx < candidates.length; idx += 1) {
    const label = labels[idx];
    if (!label) {
      continue;
    }
    const candidate = candidates[idx];
    const pos = candidate.node.getStart(sf);
    const { line: zeroLine, character } = sf.getLineAndCharacterOfPosition(pos);
    const line = zeroLine + 1;
    const col = character + 1;

    const matching = directives.filter((directive) => scopeCovers(directive.scope, pos, line));
    if (matching.length > 0) {
      for (const directive of matching) {
        directive.used = true;
      }
      exempted += 1;
    } else {
      problems.push(
        `${rel}:${line}:${col}: runtime "${candidate.kind}" check on ${label} value; parse external input with a schema at the boundary or mark a permitted exception with "// ${ALLOW_FORMAT}"`
      );
    }
  }

  for (const directive of directives) {
    if (!directive.used) {
      problems.push(`${rel}:${directive.line}:${directive.col}: unused unknown-data-allow (${directive.kind}) comment`);
    }
  }

  return { exempted, problems };
}
