import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  analyzeDiffData,
  formatMarkdown,
  maskSecret,
  normalizeNumstatPath,
  parseArgs,
  parseNumstat,
  parseUnifiedDiff,
  scanRepository,
} from "../skills/pre-pr-audit/scripts/scan-diff.mjs";

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pre-pr-audit-test-"));
  git(["init", "-b", "main"], dir);
  git(["config", "user.email", "test@example.com"], dir);
  git(["config", "user.name", "Test User"], dir);
  return dir;
}

test("maskSecret hides middle characters safely", () => {
  assert.equal(maskSecret("short"), "****");
  assert.equal(maskSecret("ABCDEFGHIJKLMNOP"), "ABCD****MNOP");
});

test("normalizeNumstatPath resolves renamed git paths", () => {
  assert.equal(normalizeNumstatPath("src/app.ts"), "src/app.ts");
  assert.equal(normalizeNumstatPath("src/{old.ts => new.ts}"), "src/new.ts");
  assert.equal(normalizeNumstatPath("old.ts => new.ts"), "new.ts");
  assert.equal(normalizeNumstatPath("src/{sub => }/file.ts"), "src/file.ts");
});

test("parseUnifiedDiff extracts exact line numbers for added lines", () => {
  const diff = [
    "diff --git a/src/demo.ts b/src/demo.ts",
    "--- a/src/demo.ts",
    "+++ b/src/demo.ts",
    "@@ -10,0 +11,2 @@ export function demo() {",
    "+  console.log('hi');",
    "+  return 42;",
  ].join("\n");

  const parsed = parseUnifiedDiff(diff);
  assert.deepEqual(parsed.files, ["src/demo.ts"]);
  assert.deepEqual(parsed.addedLines, [
    { file: "src/demo.ts", line: 11, content: "  console.log('hi');" },
    { file: "src/demo.ts", line: 12, content: "  return 42;" },
  ]);
});

test("parseNumstat handles regular and binary files", () => {
  const output = "12\t3\tsrc/index.ts\n-\t-\tassets/logo.png\n";
  const stats = parseNumstat(output);
  assert.equal(stats.length, 2);
  assert.deepEqual(stats[0], {
    file: "src/index.ts",
    binary: false,
    insertions: 12,
    deletions: 3,
  });
  assert.deepEqual(stats[1], {
    file: "assets/logo.png",
    binary: true,
    insertions: 0,
    deletions: 0,
  });
});

test("parseArgs validates required values and flags", () => {
  const opts = parseArgs(["--base", "main", "--format", "json", "--max-lines", "250"]);
  assert.equal(opts.base, "main");
  assert.equal(opts.format, "json");
  assert.equal(opts.maxLines, 250);

  assert.throws(() => parseArgs(["--base"]), /Missing value/);
  assert.throws(() => parseArgs(["--format", "xml"]), /Invalid --format/);
  assert.throws(() => parseArgs(["--unknown"]), /Unknown argument/);
});

test("analyzeDiffData flags secrets, focused tests, debug leftovers, and ignores .env.example", () => {
  // Construct synthetic tokens at runtime so push protection never triggers on test source
  const fakeAwsKey = ["AKIA", "0123456789ABCDEF"].join("");
  const fakeGhToken = ["ghp_", "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8"].join("");

  const result = analyzeDiffData({
    fileStats: [
      { file: "src/api.ts", binary: false, insertions: 10, deletions: 0 },
      { file: "src/api.test.ts", binary: false, insertions: 5, deletions: 0 },
      { file: "scripts/cli.mjs", binary: false, insertions: 2, deletions: 0 },
      { file: ".env.example", binary: false, insertions: 2, deletions: 0 },
      { file: ".env.production", binary: false, insertions: 2, deletions: 0 },
      { file: "README.md", binary: false, insertions: 3, deletions: 0 },
    ],
    addedLines: [
      { file: "src/api.ts", line: 4, content: `const key = "${fakeAwsKey}";` },
      { file: "src/api.ts", line: 5, content: `const gh = "${fakeGhToken}";` },
      { file: "src/api.ts", line: 8, content: "console.log('debug');" },
      { file: "src/api.ts", line: 9, content: "const x = data as any;" },
      { file: "src/api.ts", line: 10, content: "// TODO: tighten validation" },
      { file: "src/api.test.ts", line: 3, content: "it.only('works', () => {});" },
      { file: "scripts/cli.mjs", line: 2, content: "console.log('expected CLI output');" },
      { file: "README.md", line: 2, content: "=======" },
    ],
    untrackedFiles: [],
    repoRoot: null,
    maxLines: 400,
    scope: "branch-diff",
    trackedDirty: [],
  });

  assert.equal(result.verdict, "BLOCKED");
  const rules = result.findings.map((f) => `${f.severity}:${f.rule}:${f.file ?? ""}`);

  assert.ok(rules.includes("high:sensitive-file:.env.production"));
  assert.ok(!rules.includes("high:sensitive-file:.env.example"));
  assert.ok(rules.includes("high:secret-leak:src/api.ts"));
  assert.ok(rules.includes("high:focused-test:src/api.test.ts"));
  assert.ok(rules.includes("medium:debug-leftover:src/api.ts"));
  assert.ok(!rules.includes("medium:debug-leftover:scripts/cli.mjs"));
  assert.ok(rules.includes("medium:type-bypass:src/api.ts"));
  assert.ok(rules.includes("low:todo-added:src/api.ts"));
  assert.ok(!rules.includes("high:merge-conflict:README.md"));

  // Ensure raw secrets never appear in findings or formatted output
  const md = formatMarkdown({
    branch: "feat/api",
    scope: "branch-diff",
    baseRef: "main",
    ...result,
  });
  const serialized = JSON.stringify(result) + md;
  assert.ok(!serialized.includes(fakeAwsKey));
  assert.ok(!serialized.includes(fakeGhToken));
});

test("scanRepository end-to-end on a real branch diff", () => {
  const repo = createTempRepo();
  try {
    fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "demo" }, null, 2));
    fs.writeFileSync(path.join(repo, "package-lock.json"), "{}\n");
    fs.mkdirSync(path.join(repo, "src"));
    fs.writeFileSync(path.join(repo, "src", "math.ts"), "export const add = (a: number, b: number) => a + b;\n");
    git(["add", "."], repo);
    git(["commit", "-m", "initial commit"], repo);

    git(["checkout", "-b", "feat/subtract"], repo);
    fs.writeFileSync(
      path.join(repo, "src", "math.ts"),
      [
        "export const add = (a: number, b: number) => a + b;",
        "export const sub = (a: number, b: number) => {",
        "  console.log(a, b);",
        "  return a - b;",
        "};",
        "",
      ].join("\n"),
    );
    git(["add", "src/math.ts"], repo);
    git(["commit", "-m", "add subtract helper"], repo);

    const report = scanRepository({ cwd: repo });
    assert.equal(report.scope, "branch-diff");
    assert.equal(report.branch, "feat/subtract");
    assert.equal(report.baseRef, "main");
    assert.equal(report.verdict, "NEEDS ATTENTION");

    const rules = report.findings.map((f) => f.rule);
    assert.ok(rules.includes("debug-leftover"));
    assert.ok(rules.includes("missing-tests"));

    const md = formatMarkdown(report);
    assert.match(md, /Pre-PR Audit Report/);
    assert.match(md, /src\/math\.ts:3/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
