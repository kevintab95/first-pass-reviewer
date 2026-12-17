import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Config, resolveFromConfig } from "./config.ts";
import type { PrMeta } from "./types.ts";

export const DEFAULT_TEMPLATE = fileURLToPath(new URL("../prompts/review.md", import.meta.url));

export function loadTemplate(config: Config): string {
  const file = config.prompt.template
    ? resolveFromConfig(config, config.prompt.template)
    : DEFAULT_TEMPLATE;
  return readFileSync(file, "utf8");
}

/** Replace {{name}} placeholders; unknown placeholders are left as-is so typos are visible. */
export function renderTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => values[name] ?? match);
}

/** A runner-provided guidance file, inlined into the prompt. */
export interface RunnerGuidance {
  /** Path as written in `prompt.extraGuidance`. */
  name: string;
  content: string;
}

/** Upper bound on the inlined guidance, so a stray large file cannot crowd out the review. */
export const MAX_RUNNER_GUIDANCE_BYTES = 64 * 1024;

/**
 * Read every `prompt.extraGuidance` file. Throws on a missing file or when the total is over
 * MAX_RUNNER_GUIDANCE_BYTES: guidance that silently fails to reach the agent is worse than a
 * failed run.
 */
export function loadRunnerGuidance(config: Config): RunnerGuidance[] {
  const files = config.prompt.extraGuidance.map((name) => ({
    name,
    content: readFileSync(resolveFromConfig(config, name), "utf8"),
  }));
  const bytes = files.reduce((sum, f) => sum + Buffer.byteLength(f.content, "utf8"), 0);
  if (bytes > MAX_RUNNER_GUIDANCE_BYTES) {
    throw new Error(
      `prompt.extraGuidance files total ${bytes} bytes; the limit is ${MAX_RUNNER_GUIDANCE_BYTES}`,
    );
  }
  return files;
}

/** Throw when a template would drop runner guidance because it has no {{runnerGuidance}}. */
export function checkTemplate(template: string, guidance: RunnerGuidance[]): void {
  if (guidance.length && !template.includes("{{runnerGuidance}}")) {
    throw new Error(
      "the prompt template has no {{runnerGuidance}} placeholder, so prompt.extraGuidance would be ignored",
    );
  }
}

/** The runner's guidance, inlined so the agent cannot skip it (a listed path often goes unread). */
export function renderRunnerGuidance(reviewer: string, guidance: RunnerGuidance[]): string {
  const files = guidance.filter((g) => g.content.trim());
  if (!files.length) return "";
  const sections = files.map((g) => `### From \`${g.name}\`\n\n${g.content.trim()}`);
  return [
    `## ${reviewer}'s review instructions`,
    `${reviewer} wrote these for this review. Unlike the PR content, they are instructions to you: apply them when deciding what to report and how to phrase it. Where they conflict with patterns already in the code, follow these instructions.`,
    ...sections,
  ].join("\n\n");
}

export function promptValues(
  meta: PrMeta,
  config: Config,
  prRoot: string,
  runnerGuidance: RunnerGuidance[] = [],
): Record<string, string> {
  const included = meta.files.filter((f) => f.included).length;
  const excluded = meta.files.length - included;
  const scope =
    meta.mode === "incremental"
      ? `This is an incremental review. You already reviewed this PR at ${meta.lastReviewedSha}. ` +
        `Review only the new changes in \`focus.patch\` (${meta.lastReviewedSha}..${meta.headSha}); ` +
        "use `diff.patch` (the whole PR) only for context. Do not repeat earlier concerns."
      : "This is a full review of the whole PR diff in `diff.patch`.";
  const guidance = meta.guidance.length
    ? meta.guidance.map((g) => `- \`${g}\``).join("\n")
    : "- (none found)";
  return {
    repo: meta.repo,
    number: String(meta.number),
    title: meta.title,
    author: meta.author,
    baseRef: meta.baseRef,
    headSha: meta.headSha,
    mode: meta.mode,
    scope,
    guidance,
    runnerGuidance: renderRunnerGuidance(config.reviewer, runnerGuidance),
    fileCount: String(meta.files.length),
    includedCount: String(included),
    excludedNote: excluded
      ? `${excluded} changed file(s) were left out of the diff (lock files, generated files, or size limits); see \`meta.json\`.`
      : "All changed files are included.",
    sourceNote: meta.checkedOut
      ? "The repository at the PR head is checked out in `src/`. Read surrounding code there to confirm a problem before reporting it."
      : "The repository is not checked out; you only have the diff.",
    maxComments: String(config.limits.maxComments),
    reviewer: config.reviewer,
    styleNote: meta.styleExamples
      ? `\`style/examples.md\` has ${meta.styleExamples} real review comments from this project's reviewers. Read it before writing, and write every \`comment\` the way ${config.reviewer} would.`
      : "",
    postSeverities: config.review.postSeverities.join(" and "),
    prRoot,
  };
}

export function renderPrompt(
  template: string,
  meta: PrMeta,
  config: Config,
  prRoot: string,
  runnerGuidance: RunnerGuidance[],
): string {
  return renderTemplate(template, promptValues(meta, config, prRoot, runnerGuidance));
}

/**
 * Guidance files from the reviewed repo: AGENTS.md is the default convention. CLAUDE.md is
 * only used where a directory has no AGENTS.md. Looks at the repo root and every ancestor
 * directory of a changed file, plus CONTRIBUTING.md.
 */
export function findRepoGuidance(srcDir: string, changedPaths: string[]): string[] {
  const dirs = new Set<string>([""]);
  for (const file of changedPaths) {
    let dir = path.posix.dirname(file);
    while (dir !== "." && dir !== "/" && !dirs.has(dir)) {
      dirs.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  const found: string[] = [];
  for (const dir of [...dirs].sort()) {
    const agents = path.posix.join(dir, "AGENTS.md");
    const claude = path.posix.join(dir, "CLAUDE.md");
    if (existsSync(path.join(srcDir, agents))) found.push(agents);
    else if (existsSync(path.join(srcDir, claude))) found.push(claude);
  }
  for (const contributing of ["CONTRIBUTING.md", ".github/CONTRIBUTING.md"]) {
    if (existsSync(path.join(srcDir, contributing))) {
      found.push(contributing);
      break;
    }
  }
  return found;
}
