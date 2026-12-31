import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { README_SECTIONS, checkReadmePolicy, runReadmePolicy } from "../../readme-policy/index.js";

const SCRIPT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../../readme-policy/index.js");
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function makeRepo(files) {
  const root = mkdtempSync(join(tmpdir(), "readme-policy-"));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

const fullEn = `# Example

English | [简体中文](README.zh-CN.md)

## Features

- Fast.

## Installation

### Build from source

## Quick start

## Usage

### Supported agents

### Privacy and redaction

## Documentation

## Contributing

## Acknowledgments

## License
`;

const fullZh = `<!-- source-blob: 0123456789abcdef0123456789abcdef01234567 -->

# 示例

[English](README.md) | 简体中文

## 功能

- 快。

## 安装

### 从源码构建

## 快速开始

## 用法

### 支持的代理

### 隐私与脱敏

## 文档

## 参与贡献

## 致谢

## 许可证
`;

describe("readme-policy", () => {
  it("exports the canonical 8-section order with Contributing and License required", () => {
    assert.deepEqual(
      README_SECTIONS.map((s) => s.en),
      [
        "Features",
        "Installation",
        "Quick start",
        "Usage",
        "Documentation",
        "Contributing",
        "Acknowledgments",
        "License"
      ]
    );
    assert.deepEqual(
      README_SECTIONS.filter((s) => s.required).map((s) => s.en),
      ["Contributing", "License"]
    );
  });

  it("passes a full 8-section bilingual README pair with ### subsections", () => {
    const root = makeRepo({ "README.md": fullEn, "README.zh-CN.md": fullZh });
    assert.deepEqual(checkReadmePolicy({ root }), {
      files: ["README.md", "README.zh-CN.md"],
      problems: []
    });
  });

  it("accepts a centered HTML <h1> visual hero including multiline <h1>", () => {
    const en = `<p align="center"><img src="logo.svg" alt="Demo"></p>

<h1 align="center">
  Estela
</h1>

## Usage

### Supported agents

## Contributing

## License
`;
    const zh = `<!-- source-blob: 0123456789abcdef0123456789abcdef01234567 -->

<h1 align="center">Estela</h1>

## 用法

### 支持的代理

## 参与贡献

## 许可证
`;
    const root = makeRepo({ "README.md": en, "README.zh-CN.md": zh });
    assert.deepEqual(checkReadmePolicy({ root }).problems, []);
  });

  it("ignores commented-out template headings, fenced code blocks, inline code spans, and trailing comments", () => {
    const en = `---
title: Example
---

# Template

Inline \`<h1>\` and \`<h1>fake</h1>\` tags and \`<!-- comment -->\` stay ignored.

<!--
## Features
\`\`\`sh
echo inside comment
\`\`\`
-->

<!--
\`\`\`
-->

\`\`\`\`markdown
\`\`\`sh
# not a title
## Not a section
\`\`\`
## Also not a section
\`\`\`\`

~~~sh
## Tilde fence
~~~

## Usage <!-- note -->

## Contributing ###

## License`;
    const zh = `# 模板\r\n\r\n<!--\r\n## 功能\r\n-->\r\n\r\n## 用法\r\n\r\n## 参与贡献\r\n\r\n## 许可证`;
    const root = makeRepo({ "README.md": en, "README.zh-CN.md": zh });
    assert.deepEqual(checkReadmePolicy({ root }).problems, []);
  });

  it("handles multiple HTML <h1> tags on one line and treats closing-only ATX hashes as empty", () => {
    const dupH1 = makeRepo({
      "README.md": "<h1>One</h1> <h1>Two</h1>\n\n## Contributing\n\n## License\n"
    });
    assert.ok(checkReadmePolicy({ root: dupH1 }).problems.some((p) => p.includes("multiple top-level H1")));

    const emptyHashes = makeRepo({
      "README.md": "# ###\n\n## ###\n\n## Contributing\n\n## License\n"
    });
    const hashProblems = checkReadmePolicy({ root: emptyHashes }).problems;
    assert.ok(hashProblems.some((p) => p.includes("missing top-level")));
    assert.ok(hashProblems.some((p) => p.includes('README.md:3: empty "##" heading')));
  });

  it("does not mis-parse unmatched backtick runs before an HTML comment", () => {
    const en = "# Tool\n\n## Usage `` <!-- note` -->\n\n## Contributing\n\n## License\n";
    const root = makeRepo({ "README.md": en });
    const { problems } = checkReadmePolicy({ root });
    assert.equal(problems.length, 1);
    assert.ok(problems[0].includes('disallowed "## Usage ``"'));
    assert.ok(!problems[0].includes("<!--"));
  });

  it("skips missing translation by default and fails when requireTranslation is true", () => {
    const root = makeRepo({
      "README.md": "# Tool\n\n## Contributing\n\n## License\n"
    });
    assert.deepEqual(checkReadmePolicy({ root }), { files: ["README.md"], problems: [] });
    const strict = checkReadmePolicy({ root, requireTranslation: true });
    assert.equal(strict.problems.length, 1);
    assert.match(strict.problems[0], /README\.zh-CN\.md: file not found/);
  });

  it("rejects disallowed headings with line numbers and targeted hints", () => {
    const en = `# Tool

## Why

## Install

## Quick Start

## Supported agents

## Privacy

## Acknowledgements

## Development

## 🚀 Features

## Contributing

## License
`;
    const root = makeRepo({ "README.md": en });
    const { problems } = checkReadmePolicy({ root });
    assert.ok(problems.some((p) => p.includes('README.md:3: disallowed "## Why"')));
    assert.ok(
      problems.some((p) => p.includes('README.md:5: disallowed "## Install"') && p.includes('"## Installation"'))
    );
    assert.ok(
      problems.some((p) => p.includes('README.md:7: disallowed "## Quick Start"') && p.includes('"## Quick start"'))
    );
    assert.ok(problems.some((p) => p.includes('README.md:9: disallowed "## Supported agents"')));
    assert.ok(problems.some((p) => p.includes('README.md:11: disallowed "## Privacy"')));
    assert.ok(
      problems.some((p) => p.includes('README.md:13: disallowed "## Acknowledgements"') && p.includes("US spelling"))
    );
    assert.ok(
      problems.some((p) => p.includes('README.md:15: disallowed "## Development"') && p.includes("CONTRIBUTING.md"))
    );
    assert.ok(problems.some((p) => p.includes('README.md:17: disallowed "## 🚀 Features"')));
  });

  it("rejects duplicate, out-of-order, empty, and missing required ## headings", () => {
    const en = `# Tool

## Quick start

## Installation

## Usage

## Usage

##

## License

## Acknowledgments
`;
    const root = makeRepo({ "README.md": en });
    const { problems } = checkReadmePolicy({ root });
    assert.ok(problems.some((p) => p.includes('README.md:5: "## Installation" is out of order')));
    assert.ok(problems.some((p) => p.includes('README.md:9: duplicate "## Usage" heading (first seen at line 7)')));
    assert.ok(problems.some((p) => p.includes('README.md:11: empty "##" heading')));
    assert.ok(problems.some((p) => p.includes('README.md:15: "## Acknowledgments" is out of order')));
    assert.ok(problems.some((p) => p.includes('README.md: missing required "## Contributing" section')));
  });

  it("checks H1 presence, uniqueness, and placement before the first ##", () => {
    const missing = makeRepo({ "README.md": "## Contributing\n\n## License\n" });
    assert.ok(checkReadmePolicy({ root: missing }).problems.some((p) => p.includes("missing top-level")));

    const afterH2 = makeRepo({ "README.md": "## Contributing\n\n# Title\n\n## License\n" });
    assert.ok(checkReadmePolicy({ root: afterH2 }).problems.some((p) => p.includes("must appear before")));

    const multiple = makeRepo({ "README.md": "# First\n\n# Second\n\n## Contributing\n\n## License\n" });
    assert.ok(checkReadmePolicy({ root: multiple }).problems.some((p) => p.includes("multiple top-level H1")));
  });

  it("reports bilingual ## heading mismatches, missing sections, and extra sections", () => {
    const en = "# App\n\n## Features\n\n## Contributing\n\n## License\n";
    const mismatch = makeRepo({
      "README.md": en,
      "README.zh-CN.md": "# 应用\n\n## 安装\n\n## 参与贡献\n\n## 许可证\n"
    });
    const mismatchProblems = checkReadmePolicy({ root: mismatch }).problems;
    assert.ok(mismatchProblems.some((p) => p.includes('missing "## 功能"')));
    assert.ok(mismatchProblems.some((p) => p.includes('extra "## 安装"')));

    const missingZh = makeRepo({
      "README.md": en,
      "README.zh-CN.md": "# 应用\n\n## 参与贡献\n\n## 许可证\n"
    });
    assert.ok(checkReadmePolicy({ root: missingZh }).problems.some((p) => p.includes('missing "## 功能"')));

    const extraZh = makeRepo({
      "README.md": "# App\n\n## Contributing\n\n## License\n",
      "README.zh-CN.md": "# 应用\n\n## 功能\n\n## 参与贡献\n\n## 许可证\n"
    });
    assert.ok(checkReadmePolicy({ root: extraZh }).problems.some((p) => p.includes('extra "## 功能"')));
  });

  it("supports requiredSections and justified allowExtraSections waivers preserving anchor order", () => {
    const root = makeRepo({
      "README.md": "# App\n\n## Usage\n\n## Roadmap\n\n## FAQ\n\n## License\n",
      "README.zh-CN.md": "# 应用\n\n## 用法\n\n## 路线图\n\n## 常见问题\n\n## 许可证\n"
    });
    const ok = checkReadmePolicy({
      root,
      requiredSections: ["License"],
      allowExtraSections: [
        { en: "Roadmap", zhCN: "路线图", after: "Usage", reason: "Public milestone overview." },
        { en: "FAQ", zhCN: "常见问题", after: "Usage", reason: "Common questions after roadmap." }
      ]
    });
    assert.deepEqual(ok.problems, []);

    const startOrdered = makeRepo({
      "README.md": "# App\n\n## Overview\n\n## Status\n\n## Contributing\n\n## License\n",
      "README.zh-CN.md": "# 应用\n\n## 概览\n\n## 状态\n\n## 参与贡献\n\n## 许可证\n"
    });
    assert.deepEqual(
      checkReadmePolicy({
        root: startOrdered,
        allowExtraSections: [
          { en: "Overview", zhCN: "概览", after: "start", reason: "First summary." },
          { en: "Status", zhCN: "状态", after: "start", reason: "Second summary." }
        ]
      }).problems,
      []
    );

    const bad = checkReadmePolicy({
      root,
      requiredSections: ["Nonexistent"],
      allowExtraSections: [
        { en: "NoReason", after: "Usage", reason: "   " },
        { en: "NoZh", after: "Usage", reason: "Bilingual check active." },
        { en: "DupZh", zhCN: "用法", after: "Usage", reason: "Collides with built-in Chinese heading." },
        { en: "PaddedZh", zhCN: " 路线图 ", after: "Usage", reason: "Padded Chinese heading." },
        { en: "BadAnchor", zhCN: "错", after: "Missing", reason: "Invalid anchor." }
      ]
    });
    assert.ok(bad.problems.some((p) => p.includes("NoReason") && p.includes("reason")));
    assert.ok(bad.problems.some((p) => p.includes("NoZh") && p.includes("zhCN")));
    assert.ok(bad.problems.some((p) => p.includes("DupZh") && p.includes('duplicate zhCN section title "用法"')));
    assert.ok(bad.problems.some((p) => p.includes("PaddedZh") && p.includes("whitespace")));
    assert.ok(bad.problems.some((p) => p.includes("BadAnchor") && p.includes('unknown after section "Missing"')));
    assert.ok(bad.problems.some((p) => p.includes('requiredSections contains unknown section "Nonexistent"')));
    assert.ok(
      checkReadmePolicy({ root, translation: false, requireTranslation: true }).problems.some((p) =>
        p.includes("requireTranslation cannot be true")
      )
    );
  });

  it("uses Chinese heading hint for disallowed headings in README.zh-CN.md", () => {
    const root = makeRepo({
      "README.md": "# App\n\n## Contributing\n\n## License\n",
      "README.zh-CN.md": "# 应用\n\n## 隐私\n\n## 参与贡献\n\n## 许可证\n"
    });
    assert.ok(checkReadmePolicy({ root }).problems.some((p) => p.includes('"## 用法"')));
  });

  it("returns proper exit codes from runReadmePolicy and direct CLI execution", () => {
    const clean = makeRepo({ "README.md": fullEn, "README.zh-CN.md": fullZh });
    assert.equal(runReadmePolicy({}, ["--help"]), 0);
    assert.equal(runReadmePolicy({}, ["--unknown"]), 2);
    assert.equal(runReadmePolicy({}, ["--root"]), 2);
    assert.equal(runReadmePolicy({}, ["--no-translation", "--require-translation"]), 2);
    assert.equal(runReadmePolicy({}, ["--no-translation", "--translation", "README.zh-CN.md"]), 2);
    assert.equal(runReadmePolicy({ requiredSections: ["Missing"] }, ["--root", clean]), 2);
    assert.equal(runReadmePolicy({ requireTranslation: true }, ["--root", clean, "--no-translation"]), 0);
    assert.equal(runReadmePolicy({}, ["--root", clean]), 0);
    assert.equal(runReadmePolicy({}, ["--root", clean, "--no-translation"]), 0);

    const out = execFileSync(process.execPath, [SCRIPT_PATH, "--root", clean], { encoding: "utf8" });
    assert.match(out, /readme-policy: ok \(2 files\)/);

    const broken = makeRepo({ "README.md": "# Tool\n\n## Why\n\n## License\n" });
    assert.equal(runReadmePolicy({}, ["--root", broken]), 1);
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT_PATH, "--root", broken], { stdio: "pipe" }),
      (err) => err.status === 1
    );
    assert.throws(
      () =>
        execFileSync(process.execPath, [SCRIPT_PATH, "--no-translation", "--require-translation"], { stdio: "pipe" }),
      (err) => err.status === 2
    );
  });
});
