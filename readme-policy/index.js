#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { scanReadmeHeadings } from "./scan.js";

const USAGE =
  "usage: readme-policy [--root <dir>] [--readme <path>] [--translation <path> | --no-translation] [--require-translation]";

export const README_SECTIONS = Object.freeze([
  Object.freeze({ en: "Features", zhCN: "功能", required: false }),
  Object.freeze({ en: "Installation", zhCN: "安装", required: false }),
  Object.freeze({ en: "Quick start", zhCN: "快速开始", required: false }),
  Object.freeze({ en: "Usage", zhCN: "用法", required: false }),
  Object.freeze({ en: "Documentation", zhCN: "文档", required: false }),
  Object.freeze({ en: "Contributing", zhCN: "参与贡献", required: true }),
  Object.freeze({ en: "Acknowledgments", zhCN: "致谢", required: false }),
  Object.freeze({ en: "License", zhCN: "许可证", required: true })
]);

const SECTION_HINTS = new Map([
  ["Install", 'use "## Installation"'],
  ["Quick Start", 'use "## Quick start"'],
  ["Getting started", 'use "## Quick start"'],
  ["Getting Started", 'use "## Quick start"'],
  ["Acknowledgements", 'use "## Acknowledgments" (US spelling)'],
  ["Credits", 'use "## Acknowledgments" (US spelling)'],
  ["Development", 'use "## Contributing" and link CONTRIBUTING.md'],
  ["Docs", 'use "## Documentation"']
]);

function readText(root, relPath) {
  return readFileSync(join(root, relPath), "utf8").replaceAll("\r\n", "\n");
}

function validateExtraSection(extra, checkTranslation, seenEn, seenZh) {
  if (!extra || typeof extra.en !== "string" || extra.en.trim() === "") {
    return "allowExtraSections entry must have a non-empty en title";
  }
  if (extra.en !== extra.en.trim()) {
    return `allowExtraSections "${extra.en}": en title must not have leading or trailing whitespace`;
  }
  if (seenEn.has(extra.en)) {
    return `allowExtraSections "${extra.en}": duplicate section title`;
  }
  if (typeof extra.reason !== "string" || extra.reason.trim() === "") {
    return `allowExtraSections "${extra.en}": missing non-empty reason`;
  }
  if (checkTranslation && (typeof extra.zhCN !== "string" || extra.zhCN.trim() === "")) {
    return `allowExtraSections "${extra.en}": missing non-empty zhCN title for bilingual check`;
  }
  if (extra.zhCN !== undefined) {
    if (typeof extra.zhCN !== "string" || extra.zhCN.trim() === "") {
      return `allowExtraSections "${extra.en}": zhCN title must be a non-empty string`;
    }
    if (extra.zhCN !== extra.zhCN.trim()) {
      return `allowExtraSections "${extra.en}": zhCN title "${extra.zhCN}" must not have leading or trailing whitespace`;
    }
    if (seenZh.has(extra.zhCN)) {
      return `allowExtraSections "${extra.en}": duplicate zhCN section title "${extra.zhCN}"`;
    }
  }
  return undefined;
}

function insertExtraSection(sections, extra, lastInsertedAfter) {
  const entry = { en: extra.en, zhCN: extra.zhCN ?? "", required: false };
  const prevSibling = lastInsertedAfter.get(extra.after);
  const anchor = prevSibling ?? extra.after;
  if (anchor === "start") {
    sections.unshift(entry);
    lastInsertedAfter.set(extra.after, extra.en);
    return undefined;
  }
  const idx = sections.findIndex((s) => s.en === anchor);
  if (idx === -1) {
    return `allowExtraSections "${extra.en}": unknown after section "${extra.after}"`;
  }
  sections.splice(idx + 1, 0, entry);
  lastInsertedAfter.set(extra.after, extra.en);
  return undefined;
}

function buildActiveSections(options, checkTranslation, problems) {
  if (options.translation === false && options.requireTranslation === true) {
    problems.push("requireTranslation cannot be true when translation is false");
  }
  const sections = README_SECTIONS.map((s) => ({ ...s }));
  const seenEn = new Set(sections.map((s) => s.en));
  const seenZh = new Set(sections.map((s) => s.zhCN));
  const lastInsertedAfter = new Map();
  for (const extra of options.allowExtraSections ?? []) {
    const err = validateExtraSection(extra, checkTranslation, seenEn, seenZh);
    if (err !== undefined) {
      problems.push(err);
      continue;
    }
    const insertErr = insertExtraSection(sections, extra, lastInsertedAfter);
    if (insertErr !== undefined) {
      problems.push(insertErr);
      continue;
    }
    seenEn.add(extra.en);
    if (extra.zhCN !== undefined) {
      seenZh.add(extra.zhCN);
    }
  }
  if (options.requiredSections !== undefined) {
    const allowed = new Set(sections.map((s) => s.en));
    for (const name of options.requiredSections) {
      if (!allowed.has(name)) {
        problems.push(`requiredSections contains unknown section "${name}"`);
      }
    }
  }
  return sections;
}

function checkH1(relPath, scanned, problems) {
  const { h1s, h2s } = scanned;
  if (h1s.length === 0) {
    problems.push(`${relPath}: missing top-level "# Title" or "<h1>" heading`);
    return;
  }
  if (h1s.length > 1) {
    for (let i = 1; i < h1s.length; i += 1) {
      problems.push(`${relPath}:${h1s[i].line}: multiple top-level H1 headings (first seen at line ${h1s[0].line})`);
    }
  }
  if (h2s.length > 0 && h1s[0].line > h2s[0].line) {
    problems.push(
      `${relPath}:${h2s[0].line}: top-level "# Title" or "<h1>" must appear before "## ${h2s[0].title}" (found at line ${h1s[0].line})`
    );
  }
}

function hintForDisallowed(title, allowedList, isTranslation) {
  if (!isTranslation) {
    const specific = SECTION_HINTS.get(title);
    if (specific) {
      return specific;
    }
    return `allowed top-level "##" sections are ${allowedList}; fold project-specific topics into the introduction or "###" subsections under "## Usage"`;
  }
  return `allowed top-level "##" sections are ${allowedList}; fold project-specific topics into the introduction or "###" subsections under "## 用法"`;
}

function checkHeadingList(relPath, scanned, orderedTitles, requiredTitles, isTranslation, problems) {
  checkH1(relPath, scanned, problems);
  for (const lineNo of scanned.emptyH2Lines) {
    problems.push(`${relPath}:${lineNo}: empty "##" heading`);
  }
  const indexByTitle = new Map(orderedTitles.map((t, i) => [t, i]));
  const allowedList = orderedTitles.map((t) => `"${t}"`).join(", ");
  const seen = new Map();
  let maxIndex = -1;
  let maxTitle = "";
  let maxLine = 0;
  for (const { line, title } of scanned.h2s) {
    const idx = indexByTitle.get(title);
    if (idx === undefined) {
      problems.push(
        `${relPath}:${line}: disallowed "## ${title}" heading (${hintForDisallowed(title, allowedList, isTranslation)})`
      );
      continue;
    }
    const prevLine = seen.get(title);
    if (prevLine !== undefined) {
      problems.push(`${relPath}:${line}: duplicate "## ${title}" heading (first seen at line ${prevLine})`);
      continue;
    }
    seen.set(title, line);
    if (idx < maxIndex) {
      problems.push(
        `${relPath}:${line}: "## ${title}" is out of order (must appear before "## ${maxTitle}" at line ${maxLine})`
      );
    } else {
      maxIndex = idx;
      maxTitle = title;
      maxLine = line;
    }
  }
  for (const req of requiredTitles) {
    if (!seen.has(req)) {
      problems.push(`${relPath}: missing required "## ${req}" section`);
    }
  }
}

function checkTranslationParity(readmePath, enH2s, zhPath, zhH2s, zhByEn, problems) {
  const enByZh = new Map([...zhByEn.entries()].map(([en, zh]) => [zh, en]));
  const enSet = new Set(enH2s.map((item) => item.title));
  const zhSet = new Set(zhH2s.map((item) => item.title));
  for (const enItem of enH2s) {
    const expectedZh = zhByEn.get(enItem.title);
    if (expectedZh !== undefined && !zhSet.has(expectedZh)) {
      problems.push(
        `${zhPath}: missing "## ${expectedZh}" section to match ${readmePath}:${enItem.line} ("## ${enItem.title}")`
      );
    }
  }
  for (const zhItem of zhH2s) {
    const expectedEn = enByZh.get(zhItem.title);
    if (expectedEn !== undefined && !enSet.has(expectedEn)) {
      problems.push(`${zhPath}:${zhItem.line}: extra "## ${zhItem.title}" section with no match in ${readmePath}`);
    }
  }
}

function evaluateReadmePolicy(options = {}) {
  const root = resolve(options.root ?? process.cwd());
  const readmePath = options.readme ?? "README.md";
  const translationOption = options.translation === undefined ? "README.zh-CN.md" : options.translation;
  const requireTranslation = options.requireTranslation === true;
  const translationExists = translationOption !== false && existsSync(join(root, translationOption));
  const shouldCheckTranslation = translationOption !== false && translationExists;
  const problems = [];
  const files = [];

  const sections = buildActiveSections(options, shouldCheckTranslation, problems);
  if (problems.length > 0) {
    return { files, problems, invalidOptions: true };
  }

  const requiredEn =
    options.requiredSections !== undefined
      ? [...options.requiredSections]
      : sections.filter((s) => s.required).map((s) => s.en);
  const zhByEn = new Map(sections.map((s) => [s.en, s.zhCN]));
  const requiredZh = requiredEn.map((en) => zhByEn.get(en)).filter(Boolean);

  if (!existsSync(join(root, readmePath))) {
    problems.push(`${readmePath}: file not found`);
    return { files, problems, invalidOptions: false };
  }
  files.push(readmePath);
  const enScanned = scanReadmeHeadings(readText(root, readmePath));
  const enProblemCountBefore = problems.length;
  checkHeadingList(
    readmePath,
    enScanned,
    sections.map((s) => s.en),
    requiredEn,
    false,
    problems
  );
  const enHeadingsValid = problems.length === enProblemCountBefore;

  if (translationOption !== false) {
    if (!translationExists) {
      if (requireTranslation) {
        problems.push(`${translationOption}: file not found`);
      }
    } else {
      files.push(translationOption);
      const zhScanned = scanReadmeHeadings(readText(root, translationOption));
      const zhProblemCountBefore = problems.length;
      checkHeadingList(
        translationOption,
        zhScanned,
        sections.map((s) => s.zhCN),
        requiredZh,
        true,
        problems
      );
      if (enHeadingsValid && problems.length === zhProblemCountBefore) {
        checkTranslationParity(readmePath, enScanned.h2s, translationOption, zhScanned.h2s, zhByEn, problems);
      }
    }
  }

  return { files, problems, invalidOptions: false };
}

export function checkReadmePolicy(options = {}) {
  const { files, problems } = evaluateReadmePolicy(options);
  return { files, problems };
}

function parseCliArgs(argv) {
  const overrides = {};
  let hasNoTranslation = false;
  let hasTranslation = false;
  let hasRequireTranslation = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      return { help: true, overrides };
    }
    if (arg === "--no-translation") {
      hasNoTranslation = true;
      overrides.translation = false;
      continue;
    }
    if (arg === "--require-translation") {
      hasRequireTranslation = true;
      overrides.requireTranslation = true;
      continue;
    }
    if (arg === "--root" || arg === "--readme" || arg === "--translation") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) {
        return { error: `missing value for ${arg}` };
      }
      if (arg === "--translation") {
        hasTranslation = true;
      }
      overrides[arg.slice(2)] = value;
      i += 1;
      continue;
    }
    return { error: `unknown argument: ${arg}` };
  }
  if (hasNoTranslation && hasTranslation) {
    return { error: "--no-translation cannot be combined with --translation" };
  }
  if (hasNoTranslation && hasRequireTranslation) {
    return { error: "--no-translation cannot be combined with --require-translation" };
  }
  return { help: false, overrides };
}

export function runReadmePolicy(options = {}, argv = process.argv.slice(2)) {
  const parsed = parseCliArgs(argv);
  if (parsed.error) {
    console.error(`readme-policy: ${parsed.error}\n${USAGE}`);
    return 2;
  }
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }
  const merged = { ...options, ...parsed.overrides };
  if (parsed.overrides.translation === false) {
    merged.requireTranslation = false;
  }
  const result = evaluateReadmePolicy(merged);
  if (result.problems.length > 0) {
    console.error("readme-policy: failed");
    for (const problem of result.problems) {
      console.error(`  - ${problem}`);
    }
    return result.invalidOptions ? 2 : 1;
  }
  const label = result.files.length === 1 ? "file" : "files";
  console.log(`readme-policy: ok (${result.files.length} ${label})`);
  return 0;
}

const canonical = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
if (process.argv[1] && canonical(process.argv[1]) === canonical(fileURLToPath(import.meta.url))) {
  process.exitCode = runReadmePolicy();
}
