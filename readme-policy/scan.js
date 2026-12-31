const FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;
const ATX_H1_RE = /^ {0,3}#(?!#)(.*)$/;
const ATX_H2_RE = /^ {0,3}##(?!#)(.*)$/;
const TRAILING_HASHES_RE = /(?:^|[ \t]+)#+[ \t]*$/;
const HTML_H1_OPEN_RE = /<h1\b[^>]*>/i;
const HTML_H1_CLOSE_RE = /<\/h1\s*>/i;
const IMG_ALT_RE = /\balt\s*=\s*(?:"([^"]+)"|'([^']+)')/i;

function skipLeadingFrontmatter(lines) {
  if (lines[0] !== "---") {
    return 0;
  }
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === "---" || lines[i] === "...") {
      return i + 1;
    }
  }
  return 0;
}

function matchClosingBackticks(line, start, tickLen) {
  let pos = start;
  while (pos < line.length) {
    if (line[pos] !== "`") {
      pos += 1;
      continue;
    }
    let end = pos;
    while (end < line.length && line[end] === "`") {
      end += 1;
    }
    if (end - pos === tickLen) {
      return end;
    }
    pos = end;
  }
  return -1;
}

/**
 * Strips HTML comments while returning both:
 * - `withCode`: inline code spans preserved (for ATX heading titles),
 * - `withoutCode`: inline code spans masked with spaces (for HTML `<h1>` detection).
 */
function stripComments(line, state) {
  let withCode = "";
  let withoutCode = "";
  let i = 0;
  while (i < line.length) {
    if (state.inComment) {
      const close = line.indexOf("-->", i);
      if (close === -1) {
        return { withCode, withoutCode };
      }
      state.inComment = false;
      i = close + 3;
      continue;
    }
    if (line.startsWith("<!--", i)) {
      state.inComment = true;
      i += 4;
      continue;
    }
    if (line[i] === "`") {
      let end = i;
      while (end < line.length && line[end] === "`") {
        end += 1;
      }
      const close = matchClosingBackticks(line, end, end - i);
      if (close !== -1) {
        const span = line.slice(i, close);
        withCode += span;
        withoutCode += " ".repeat(span.length);
        i = close;
        continue;
      }
      const run = line.slice(i, end);
      withCode += run;
      withoutCode += run;
      i = end;
      continue;
    }
    withCode += line[i];
    withoutCode += line[i];
    i += 1;
  }
  return { withCode, withoutCode };
}

/** Returns true when the current line is inside a fenced code block (including opening and closing fence lines). */
function consumeFenceLine(trimmed, state) {
  const match = FENCE_RE.exec(trimmed);
  if (!match) {
    return state.fenceChar !== undefined;
  }
  const marker = match[1];
  const rest = match[2];
  if (state.fenceChar === undefined) {
    if (marker[0] === "`" && rest.includes("`")) {
      return false;
    }
    state.fenceChar = marker[0];
    state.fenceLen = marker.length;
    return true;
  }
  if (marker[0] === state.fenceChar && marker.length >= state.fenceLen && rest.trim() === "") {
    state.fenceChar = undefined;
    state.fenceLen = 0;
    return true;
  }
  return true;
}

function hasVisibleHtmlText(fragment) {
  if (fragment.replace(/<[^>]+>/g, "").trim().length > 0) {
    return true;
  }
  const alt = IMG_ALT_RE.exec(fragment);
  return Boolean(alt && (alt[1] || alt[2] || "").trim().length > 0);
}

function consumeHtmlH1(text, lineNo, state, h1s) {
  let rest = text;
  while (rest.length > 0) {
    if (state.inHtmlH1) {
      const closeIdx = rest.search(HTML_H1_CLOSE_RE);
      const slice = closeIdx === -1 ? rest : rest.slice(0, closeIdx);
      if (hasVisibleHtmlText(slice)) {
        state.htmlH1HasContent = true;
      }
      if (closeIdx === -1) {
        return;
      }
      if (state.htmlH1HasContent) {
        h1s.push({ line: state.htmlH1Line });
      }
      state.inHtmlH1 = false;
      state.htmlH1Line = 0;
      state.htmlH1HasContent = false;
      const closeMatch = HTML_H1_CLOSE_RE.exec(rest);
      rest = closeMatch ? rest.slice(closeMatch.index + closeMatch[0].length) : "";
      continue;
    }
    const open = HTML_H1_OPEN_RE.exec(rest);
    if (!open) {
      return;
    }
    state.inHtmlH1 = true;
    state.htmlH1Line = lineNo;
    state.htmlH1HasContent = false;
    rest = rest.slice(open.index + open[0].length);
  }
}

function extractAtxTitle(rawRest) {
  return rawRest.replace(TRAILING_HASHES_RE, "").trim();
}

export function scanReadmeHeadings(text) {
  const lines = text.split("\n");
  const start = skipLeadingFrontmatter(lines);
  /** @type {{ fenceChar: string | undefined; fenceLen: number; inComment: boolean; inHtmlH1: boolean; htmlH1Line: number; htmlH1HasContent: boolean }} */
  const state = {
    fenceChar: undefined,
    fenceLen: 0,
    inComment: false,
    inHtmlH1: false,
    htmlH1Line: 0,
    htmlH1HasContent: false
  };
  const h1s = [];
  const h2s = [];
  const emptyH2Lines = [];
  for (let i = start; i < lines.length; i += 1) {
    const raw = lines[i];
    const lineNo = i + 1;
    if (!state.inComment && consumeFenceLine(raw.trimStart(), state)) {
      continue;
    }
    const { withCode, withoutCode } = stripComments(raw, state);
    if (state.inHtmlH1 || HTML_H1_OPEN_RE.test(withoutCode)) {
      consumeHtmlH1(withoutCode, lineNo, state, h1s);
      continue;
    }
    const h1 = ATX_H1_RE.exec(withCode);
    if (h1 && (h1[1] === "" || /^[ \t]/.test(h1[1]))) {
      if (extractAtxTitle(h1[1]) !== "") {
        h1s.push({ line: lineNo });
      }
      continue;
    }
    const h2 = ATX_H2_RE.exec(withCode);
    if (h2 && (h2[1] === "" || /^[ \t]/.test(h2[1]))) {
      const title = extractAtxTitle(h2[1]);
      if (title === "") {
        emptyH2Lines.push(lineNo);
      } else {
        h2s.push({ line: lineNo, title });
      }
    }
  }
  return { h1s, h2s, emptyH2Lines };
}
