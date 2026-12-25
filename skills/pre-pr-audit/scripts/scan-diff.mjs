#!/usr/bin/env node

/**
 * pre-pr-audit: Deterministic Git diff scanner for PR readiness.
 * Zero external dependencies — requires Node.js 18+ and Git.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "Cargo.lock",
  "Gemfile.lock",
  "poetry.lock",
  "uv.lock",
  "composer.lock",
  "go.sum",
]);

const SENSITIVE_FILE_PATTERNS = [
  /(?:^|\/)\.env(?:\.(?!example$|sample$|template$|dist$)[^/]+)?$/i,
  /(?:^|\/)(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\.pub)?$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/i,
  /(?:^|\/)(?:credentials|service[-_]?account[^/]*)\.json$/i,
  /(?:^|\/)\.(?:npmrc|pypirc|netrc)$/i,
];

const SECRET_RULES = [
  {
    id: "aws-access-key",
    label: "AWS Access Key ID",
    regex: /\b(AKIA[0-9A-Z]{16})\b/,
    alwaysScanDocs: true,
  },
  {
    id: "private-key-header",
    label: "Private key block",
    regex: /(-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----)/,
    alwaysScanDocs: true,
  },
  {
    id: "github-token",
    label: "GitHub personal access token",
    regex: /\b(gh[pousr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/,
    alwaysScanDocs: true,
  },
  {
    id: "stripe-live-key",
    label: "Stripe live API key",
    regex: /\b(sk_live_[0-9a-zA-Z]{20,})\b/,
    alwaysScanDocs: true,
  },
  {
    id: "slack-token",
    label: "Slack token",
    regex: /\b(xox[baprs]-[0-9a-zA-Z-]{10,})\b/,
    alwaysScanDocs: true,
  },
  {
    id: "google-api-key",
    label: "Google API key",
    regex: /\b(AIza[0-9A-Za-z\-_]{35})\b/,
    alwaysScanDocs: true,
  },
  {
    id: "generic-secret",
    label: "Hardcoded secret assignment",
    regex:
      /\b(?:api[_-]?key|api[_-]?secret|client[_-]?secret|access[_-]?token|auth[_-]?token|private[_-]?key|secret[_-]?key|db[_-]?password|password|passwd)\s*[:=]\s*["'`]([A-Za-z0-9_\-/+=.]{16,})["'`]/i,
    alwaysScanDocs: false,
  },
];

const PLACEHOLDER_RE =
  /(?:example|sample|dummy|fake|test|changeme|replace|your[_-]|placeholder|xxxx|\*{4}|<[^>]+>|\$\{)/i;

const CODE_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".py",
  ".go",
  ".rs",
  ".rb",
  ".java",
  ".kt",
  ".cs",
  ".php",
  ".vue",
  ".svelte",
]);

const JS_TS_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".vue",
  ".svelte",
]);

const DOC_EXTENSIONS = new Set([".md", ".mdx", ".txt", ".rst", ".adoc"]);

const CONFIG_EXTENSIONS = new Set([
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
]);

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined || value.startsWith("-")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

export function parseArgs(argv) {
  const options = {
    base: null,
    staged: false,
    workingTree: false,
    cwd: process.cwd(),
    format: "md",
    maxLines: 400,
    failOn: "none",
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--base":
        options.base = requireValue(argv, ++i, "--base");
        break;
      case "--staged":
        options.staged = true;
        break;
      case "--working-tree":
        options.workingTree = true;
        break;
      case "--cwd":
        options.cwd = path.resolve(requireValue(argv, ++i, "--cwd"));
        break;
      case "--format":
        options.format = requireValue(argv, ++i, "--format").toLowerCase();
        break;
      case "--max-lines": {
        const raw = requireValue(argv, ++i, "--max-lines");
        const parsed = Number.parseInt(raw, 10);
        if (Number.isNaN(parsed) || parsed <= 0) {
          throw new Error(`Invalid --max-lines "${raw}". Must be a positive integer.`);
        }
        options.maxLines = parsed;
        break;
      }
      case "--fail-on":
        options.failOn = requireValue(argv, ++i, "--fail-on").toLowerCase();
        break;
      case "-h":
      case "--help":
        options.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!["md", "json"].includes(options.format)) {
    throw new Error(`Invalid --format "${options.format}". Use "md" or "json".`);
  }
  if (!["none", "high", "medium"].includes(options.failOn)) {
    throw new Error(`Invalid --fail-on "${options.failOn}". Use "none", "high", or "medium".`);
  }

  return options;
}

function runGit(args, cwd, { allowFailure = false } = {}) {
  try {
    return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 25 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (allowFailure) return null;
    const stderr = err?.stderr ? String(err.stderr).trim() : err.message;
    throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
  }
}

export function maskSecret(value) {
  if (!value || value.length <= 8) return "****";
  return `${value.slice(0, 4)}****${value.slice(-4)}`;
}

export function isLockfile(filePath) {
  return LOCKFILE_NAMES.has(path.basename(filePath));
}

export function isTestFile(filePath) {
  const normalized = filePath.replace(/\\/g, "/");
  return (
    /(?:^|\/)(?:__tests__|tests?|specs?)\//i.test(normalized) ||
    /\.(?:test|spec)\.[^./]+$/i.test(normalized)
  );
}

export function isCliOrScriptFile(filePath) {
  const normalized = filePath.replace(/\\/g, "/");
  return /(?:^|\/)(?:scripts?|bin|cli)\//i.test(normalized) || /(?:^|\/)cli\.[^./]+$/i.test(normalized);
}

export function categorizeFile(filePath) {
  const normalized = filePath.replace(/\\/g, "/");
  const ext = path.extname(normalized).toLowerCase();
  if (isLockfile(normalized)) return "lockfiles";
  if (isTestFile(normalized)) return "tests";
  if (DOC_EXTENSIONS.has(ext) || /(?:^|\/)docs?\//i.test(normalized)) return "docs";
  if (CODE_EXTENSIONS.has(ext)) return "source";
  if (
    CONFIG_EXTENSIONS.has(ext) ||
    path.basename(normalized).startsWith(".") ||
    /(?:config|rc)\.[^./]+$/i.test(normalized)
  ) {
    return "config";
  }
  return "other";
}

export function parseUnifiedDiff(diffText) {
  const addedLines = [];
  const files = new Set();
  let currentFile = null;
  let currentLine = 0;

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith("+++ ")) {
      const target = rawLine.slice(4).trim();
      if (target === "/dev/null") {
        currentFile = null;
      } else {
        currentFile = target.startsWith("b/") ? target.slice(2) : target;
        files.add(currentFile);
      }
      continue;
    }

    if (rawLine.startsWith("@@ ")) {
      const match = /\+(\d+)(?:,\d+)?/.exec(rawLine);
      if (match) {
        currentLine = Number.parseInt(match[1], 10);
      }
      continue;
    }

    if (!currentFile) continue;

    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      addedLines.push({
        file: currentFile,
        line: currentLine,
        content: rawLine.slice(1),
      });
      currentLine += 1;
    } else if (rawLine.startsWith(" ")) {
      currentLine += 1;
    }
  }

  return { files: [...files], addedLines };
}

export function normalizeNumstatPath(rawPath) {
  if (!rawPath.includes(" => ")) return rawPath;
  return rawPath
    .replace(/\{[^{}]* => ([^{}]*)\}/g, "$1")
    .replace(/^.* => /, "")
    .replace(/\/+/g, "/");
}

export function parseNumstat(numstatText) {
  const stats = [];
  for (const line of numstatText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const [insRaw, delRaw, ...fileParts] = parts;
    const file = normalizeNumstatPath(fileParts.join("\t"));
    const binary = insRaw === "-" && delRaw === "-";
    stats.push({
      file,
      binary,
      insertions: binary ? 0 : Number.parseInt(insRaw, 10) || 0,
      deletions: binary ? 0 : Number.parseInt(delRaw, 10) || 0,
    });
  }
  return stats;
}

function detectBaseRef(cwd, explicitBase) {
  if (explicitBase) {
    const ok = runGit(["rev-parse", "--verify", "--quiet", explicitBase], cwd, {
      allowFailure: true,
    });
    if (!ok) {
      throw new Error(`Base ref "${explicitBase}" does not exist in this repository.`);
    }
    return explicitBase;
  }

  const originHead = runGit(
    ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    cwd,
    { allowFailure: true },
  )?.trim();

  const candidates = [originHead, "origin/main", "origin/master", "main", "master", "develop"].filter(
    Boolean,
  );

  for (const ref of candidates) {
    const exists = runGit(["rev-parse", "--verify", "--quiet", ref], cwd, { allowFailure: true });
    if (exists) return ref;
  }

  return null;
}

function parsePorcelainStatus(statusText) {
  const trackedDirty = [];
  const untracked = [];

  for (const line of statusText.split(/\r?\n/)) {
    if (!line) continue;
    const code = line.slice(0, 2);
    const file = line.slice(3).trim().split(" -> ").pop();
    if (!file) continue;
    if (code === "??") {
      untracked.push(file);
    } else {
      trackedDirty.push(file);
    }
  }

  return { trackedDirty, untracked };
}

export function analyzeDiffData({
  fileStats,
  addedLines,
  untrackedFiles,
  repoRoot,
  maxLines,
  scope,
  trackedDirty,
}) {
  const findings = [];
  const allTouchedFiles = new Set([
    ...fileStats.map((f) => f.file),
    ...(scope === "working-tree" ? untrackedFiles : []),
  ]);

  // 1. Sensitive files
  for (const file of allTouchedFiles) {
    if (SENSITIVE_FILE_PATTERNS.some((re) => re.test(file))) {
      findings.push({
        severity: "high",
        rule: "sensitive-file",
        file,
        line: null,
        message: "Potentially sensitive credential or environment file included in changes.",
      });
    }
  }

  // 2. Binary files
  for (const stat of fileStats) {
    if (stat.binary) {
      findings.push({
        severity: "low",
        rule: "binary-file",
        file: stat.file,
        line: null,
        message: "Binary file added or modified; confirm it belongs in Git.",
      });
    }
  }

  // Track conflict markers per file to avoid false positives on Markdown "======="
  const conflictAngleFiles = new Set();
  const pendingEqualsMarkers = [];

  // 3. Line-level scans
  for (const entry of addedLines) {
    const { file, line, content } = entry;
    const ext = path.extname(file).toLowerCase();
    const isDoc = DOC_EXTENSIONS.has(ext);
    const isJsTs = JS_TS_EXTENSIONS.has(ext);
    const isPy = ext === ".py";
    const isTest = isTestFile(file);
    const isCli = isCliOrScriptFile(file);

    // 3a. Secrets
    for (const rule of SECRET_RULES) {
      if (isDoc && !rule.alwaysScanDocs) continue;
      const match = rule.regex.exec(content);
      if (!match) continue;
      const rawSecret = match[1] ?? match[0];
      if (rule.id === "generic-secret" && (PLACEHOLDER_RE.test(rawSecret) || PLACEHOLDER_RE.test(content))) {
        continue;
      }
      findings.push({
        severity: "high",
        rule: "secret-leak",
        file,
        line,
        message: `Potential ${rule.label} detected (${maskSecret(rawSecret)}).`,
      });
      break;
    }

    // 3b. Merge conflict markers
    if (/^(?:<{7}\s|>{7}\s)/.test(content)) {
      conflictAngleFiles.add(file);
      findings.push({
        severity: "high",
        rule: "merge-conflict",
        file,
        line,
        message: "Unresolved Git merge conflict marker.",
      });
    } else if (/^={7}$/.test(content)) {
      pendingEqualsMarkers.push({ file, line });
    }

    // 3c. Focused tests (.only / fit / fdescribe)
    if (isJsTs && (/\b(?:it|test|describe|context)\.only\s*\(/.test(content) || /\b(?:fit|fdescribe)\s*\(/.test(content))) {
      findings.push({
        severity: "high",
        rule: "focused-test",
        file,
        line,
        message: "Focused test (.only / fit / fdescribe) will silently skip other tests in CI.",
      });
    }

    // 3d. Skipped tests
    if (isJsTs && (/\b(?:it|test|describe|context)\.skip\s*\(/.test(content) || /\b(?:xit|xdescribe)\s*\(/.test(content))) {
      findings.push({
        severity: "medium",
        rule: "skipped-test",
        file,
        line,
        message: "Skipped test added; confirm this is intentional or link a tracking issue.",
      });
    }

    // 3e. Debug leftovers
    if (isJsTs && /\bdebugger\b;?/.test(content)) {
      findings.push({
        severity: "medium",
        rule: "debug-leftover",
        file,
        line,
        message: "Debugger statement left in code.",
      });
    } else if (isJsTs && !isCli && !isTest && /\bconsole\.(?:log|debug|trace)\s*\(/.test(content)) {
      findings.push({
        severity: "medium",
        rule: "debug-leftover",
        file,
        line,
        message: "Debug console statement added in application source.",
      });
    } else if (isPy && /\b(?:breakpoint|pdb\.set_trace|ipdb\.set_trace)\s*\(/.test(content)) {
      findings.push({
        severity: "medium",
        rule: "debug-leftover",
        file,
        line,
        message: "Python debugger breakpoint left in code.",
      });
    }

    // 3f. TypeScript & ESLint bypasses
    if (isJsTs && /@ts-(?:ignore|nocheck)\b/.test(content)) {
      findings.push({
        severity: "medium",
        rule: "type-bypass",
        file,
        line,
        message: "TypeScript suppression directive (@ts-ignore / @ts-nocheck) added.",
      });
    } else if (isJsTs && /\beslint-disable(?:-next-line)?\b/.test(content) && !/--\s+\S/.test(content)) {
      findings.push({
        severity: "medium",
        rule: "lint-bypass",
        file,
        line,
        message: "ESLint disable comment added without an inline reason (`-- reason`).",
      });
    } else if ([".ts", ".tsx", ".mts", ".cts"].includes(ext) && !isTest && /\bas\s+any\b/.test(content)) {
      findings.push({
        severity: "medium",
        rule: "type-bypass",
        file,
        line,
        message: "Unsafe `as any` type assertion added.",
      });
    }

    // 3g. New TODO / FIXME / HACK comments
    const todoMatch = /(?:\/\/|#|\/\*|\*|<!--)\s*(TODO|FIXME|HACK|XXX)\b[:\s-]*(.*)$/.exec(content);
    if (todoMatch) {
      const note = todoMatch[2]?.trim().slice(0, 80);
      findings.push({
        severity: "low",
        rule: "todo-added",
        file,
        line,
        message: note ? `New ${todoMatch[1]} comment: "${note}"` : `New ${todoMatch[1]} comment added.`,
      });
    }
  }

  for (const marker of pendingEqualsMarkers) {
    if (conflictAngleFiles.has(marker.file)) {
      findings.push({
        severity: "high",
        rule: "merge-conflict",
        file: marker.file,
        line: marker.line,
        message: "Unresolved Git merge conflict separator (`=======`).",
      });
    }
  }

  // 4. Categorization & size metrics
  const categories = {
    source: [],
    tests: [],
    config: [],
    docs: [],
    lockfiles: [],
    other: [],
  };

  let nonLockInsertions = 0;
  let nonLockDeletions = 0;
  let nonLockFiles = 0;

  for (const stat of fileStats) {
    const cat = categorizeFile(stat.file);
    categories[cat].push(stat.file);
    if (cat !== "lockfiles") {
      nonLockInsertions += stat.insertions;
      nonLockDeletions += stat.deletions;
      nonLockFiles += 1;
    }
  }

  const nonLockTotal = nonLockInsertions + nonLockDeletions;
  if (nonLockTotal > Math.round(maxLines * 2.5)) {
    findings.push({
      severity: "high",
      rule: "large-pr",
      file: null,
      line: null,
      message: `Very large diff (${nonLockTotal} non-lockfile lines changed across ${nonLockFiles} files). Strongly consider splitting into smaller PRs.`,
    });
  } else if (nonLockTotal > maxLines) {
    findings.push({
      severity: "medium",
      rule: "large-pr",
      file: null,
      line: null,
      message: `Large diff (${nonLockTotal} non-lockfile lines changed, threshold ${maxLines}). Consider whether this can be split.`,
    });
  }

  if (nonLockFiles > 20) {
    findings.push({
      severity: "medium",
      rule: "many-files",
      file: null,
      line: null,
      message: `${nonLockFiles} non-lockfile files touched. Double-check for accidental scope creep.`,
    });
  }

  // 5. Lockfile drift
  const pkgJsonChanged = [...allTouchedFiles].some((f) => path.basename(f) === "package.json");
  const jsLockChanged = [...allTouchedFiles].some((f) =>
    ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"].includes(
      path.basename(f),
    ),
  );
  const repoHasJsLock = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"].some(
    (name) => repoRoot && fs.existsSync(path.join(repoRoot, name)),
  );
  const pkgDepsChanged = addedLines.some(
    (l) =>
      path.basename(l.file) === "package.json" &&
      /"(?:dependencies|devDependencies|peerDependencies|optionalDependencies|overrides)"/.test(
        l.content,
      ),
  );

  if (pkgJsonChanged && repoHasJsLock && !jsLockChanged) {
    findings.push({
      severity: "medium",
      rule: "lockfile-drift",
      file: "package.json",
      line: null,
      message: pkgDepsChanged
        ? "package.json dependencies changed without updating the lockfile."
        : "package.json changed while the lockfile was untouched; verify lockfile is in sync.",
    });
  } else if (jsLockChanged && !pkgJsonChanged) {
    findings.push({
      severity: "low",
      rule: "lockfile-drift",
      file: null,
      line: null,
      message: "Lockfile changed without package.json changes; confirm dependency update is intentional.",
    });
  }

  // 6. Missing tests advisory
  if (categories.source.length > 0 && categories.tests.length === 0) {
    findings.push({
      severity: "medium",
      rule: "missing-tests",
      file: null,
      line: null,
      message: `${categories.source.length} source file(s) changed with 0 test files updated.`,
    });
  }

  // 7. Uncommitted files when scanning branch diff
  if (scope === "branch-diff" && (trackedDirty.length > 0 || untrackedFiles.length > 0)) {
    const totalUncommitted = trackedDirty.length + untrackedFiles.length;
    findings.push({
      severity: "low",
      rule: "uncommitted-changes",
      file: null,
      line: null,
      message: `${totalUncommitted} uncommitted file(s) present in working tree (not included in branch diff).`,
    });
  }

  const counts = {
    high: findings.filter((f) => f.severity === "high").length,
    medium: findings.filter((f) => f.severity === "medium").length,
    low: findings.filter((f) => f.severity === "low").length,
  };

  let verdict = "READY";
  if (counts.high > 0) verdict = "BLOCKED";
  else if (counts.medium > 0) verdict = "NEEDS ATTENTION";

  return {
    verdict,
    counts,
    stats: {
      totalFiles: fileStats.length,
      nonLockFiles,
      insertions: nonLockInsertions,
      deletions: nonLockDeletions,
      categories,
    },
    findings,
  };
}

export function scanRepository(options) {
  const cwd = options.cwd ?? process.cwd();
  const repoRoot = runGit(["rev-parse", "--show-toplevel"], cwd, { allowFailure: true })?.trim();
  if (!repoRoot) {
    throw new Error(`Not inside a Git repository: ${cwd}`);
  }

  const branch =
    runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot, { allowFailure: true })?.trim() ??
    "HEAD";
  const hasHead = Boolean(
    runGit(["rev-parse", "--verify", "--quiet", "HEAD"], repoRoot, { allowFailure: true }),
  );
  const statusText = runGit(["status", "--porcelain"], repoRoot, { allowFailure: true }) ?? "";
  const { trackedDirty, untracked } = parsePorcelainStatus(statusText);

  let scope = "branch-diff";
  let baseRef = null;
  let diffArgs = [];
  let numstatArgs = [];

  if (options.staged || !hasHead) {
    scope = "staged";
    diffArgs = ["diff", "--cached", "--unified=0", "--no-color"];
    numstatArgs = ["diff", "--cached", "--numstat"];
  } else if (options.workingTree) {
    scope = "working-tree";
    diffArgs = ["diff", "HEAD", "--unified=0", "--no-color"];
    numstatArgs = ["diff", "HEAD", "--numstat"];
  } else {
    baseRef = detectBaseRef(repoRoot, options.base);
    if (baseRef) {
      const mergeBase = runGit(["merge-base", baseRef, "HEAD"], repoRoot, {
        allowFailure: true,
      })?.trim();
      const headSha = runGit(["rev-parse", "HEAD"], repoRoot).trim();

      if (mergeBase && mergeBase !== headSha) {
        scope = "branch-diff";
        diffArgs = ["diff", `${mergeBase}...HEAD`, "--unified=0", "--no-color"];
        numstatArgs = ["diff", `${mergeBase}...HEAD`, "--numstat"];
      } else {
        // No commits ahead of base; inspect local working tree changes instead
        scope = "working-tree";
        diffArgs = ["diff", "HEAD", "--unified=0", "--no-color"];
        numstatArgs = ["diff", "HEAD", "--numstat"];
      }
    } else {
      scope = "working-tree";
      diffArgs = ["diff", "HEAD", "--unified=0", "--no-color"];
      numstatArgs = ["diff", "HEAD", "--numstat"];
    }
  }

  const diffText = runGit(diffArgs, repoRoot);
  const numstatText = runGit(numstatArgs, repoRoot);
  const fileStats = parseNumstat(numstatText);
  const { addedLines } = parseUnifiedDiff(diffText);

  const analysis = analyzeDiffData({
    fileStats,
    addedLines,
    untrackedFiles: untracked,
    repoRoot,
    maxLines: options.maxLines ?? 400,
    scope,
    trackedDirty,
  });

  return {
    repoRoot,
    branch,
    baseRef,
    scope,
    uncommittedFiles: {
      trackedDirty,
      untracked,
    },
    ...analysis,
  };
}

export function formatMarkdown(report) {
  const lines = [];
  lines.push(`# Pre-PR Audit Report — **${report.verdict}**`);
  lines.push("");
  lines.push(
    `- **Branch:** \`${report.branch}\` (${report.scope}${report.baseRef ? ` vs \`${report.baseRef}\`` : ""})`,
  );
  lines.push(
    `- **Diff Size (non-lockfile):** ${report.stats.nonLockFiles} file(s), +${report.stats.insertions} / -${report.stats.deletions} lines`,
  );
  lines.push(
    `- **Findings:** ${report.counts.high} high, ${report.counts.medium} medium, ${report.counts.low} low`,
  );
  lines.push("");

  if (report.findings.length === 0) {
    lines.push("No automated issues detected.");
    return lines.join("\n");
  }

  for (const sev of ["high", "medium", "low"]) {
    const group = report.findings.filter((f) => f.severity === sev);
    if (group.length === 0) continue;
    lines.push(`## ${sev.toUpperCase()} (${group.length})`);
    for (const item of group) {
      const loc = item.file ? `\`${item.file}${item.line ? `:${item.line}` : ""}\` — ` : "";
      lines.push(`- ${loc}**[${item.rule}]** ${item.message}`);
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

function printHelp() {
  console.log(`Usage: node scan-diff.mjs [options]

Options:
  --base <ref>          Base branch or commit to compare against (auto-detected by default)
  --staged              Scan only staged changes
  --working-tree        Scan staged + unstaged working tree changes against HEAD
  --cwd <path>          Target Git repository path (default: current directory)
  --format <md|json>    Output format (default: md)
  --max-lines <n>       Non-lockfile line threshold for large-PR warning (default: 400)
  --fail-on <level>     Exit with code 2 on findings at/above: none, high, medium (default: none)
  -h, --help            Show this help message`);
}

function shouldFail(report, failOn) {
  if (failOn === "high") return report.counts.high > 0;
  if (failOn === "medium") return report.counts.high > 0 || report.counts.medium > 0;
  return false;
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  const self = path.resolve(fileURLToPath(import.meta.url));
  return process.platform === "win32"
    ? entry.toLowerCase() === self.toLowerCase()
    : entry === self;
}

if (isExecutedDirectly()) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      printHelp();
      process.exit(0);
    }
    const report = scanRepository(options);
    if (options.format === "json") {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatMarkdown(report));
    }
    if (shouldFail(report, options.failOn)) {
      process.exit(2);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
