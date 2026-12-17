import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.ts";
import {
  checkTemplate,
  DEFAULT_TEMPLATE,
  loadRunnerGuidance,
  loadTemplate,
  MAX_RUNNER_GUIDANCE_BYTES,
  renderPrompt,
} from "../src/prompt.ts";
import type { PrMeta } from "../src/types.ts";

const meta: PrMeta = {
  repo: "org/repo",
  number: 42,
  title: "Add topic translations",
  url: "https://github.com/org/repo/pull/42",
  author: "bob",
  body: "",
  baseRef: "develop",
  headSha: "0123456789abcdef",
  mode: "full",
  files: [],
  guidance: ["src/AGENTS.md"],
  checkedOut: true,
  styleExamples: 0,
};

function runner(files: Record<string, string>, extraGuidance = Object.keys(files)) {
  const dir = mkdtempSync(path.join(tmpdir(), "fpr-prompt-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);
  return parseConfig({ reviewer: "alice", repos: ["org/repo"], prompt: { extraGuidance } }, dir);
}

describe("runner guidance", () => {
  it("is inlined into the default prompt, before what to look for", () => {
    const config = runner({ "noisy.md": "Be suspicious of silent fallbacks.\n" });
    const guidance = loadRunnerGuidance(config);
    const template = loadTemplate(config);
    checkTemplate(template, guidance);
    const prompt = renderPrompt(template, meta, config, "/work/pr", guidance);

    expect(prompt).toContain("## alice's review instructions");
    expect(prompt).toContain("### From `noisy.md`\n\nBe suspicious of silent fallbacks.");
    expect(prompt.indexOf("Be suspicious")).toBeLessThan(prompt.indexOf("## What to look for"));
    // Only repo guidance is listed by path.
    expect(prompt).toContain("- `src/AGENTS.md`");
    expect(prompt).not.toContain("guidance/noisy.md");
    expect(prompt).not.toContain("{{runnerGuidance}}");
  });

  it("renders nothing when there is no runner guidance", () => {
    const config = runner({}, []);
    const prompt = renderPrompt(loadTemplate(config), meta, config, "/work/pr", []);
    expect(prompt).not.toContain("review instructions");
    expect(prompt).not.toContain("{{runnerGuidance}}");
  });

  it("does not expand placeholders inside guidance text", () => {
    const config = runner({ "g.md": "Literal {{reviewer}} here." });
    const guidance = loadRunnerGuidance(config);
    const prompt = renderPrompt(loadTemplate(config), meta, config, "/w", guidance);
    expect(prompt).toContain("Literal {{reviewer}} here.");
  });

  it("fails on a missing file", () => {
    const config = runner({}, ["missing.md"]);
    expect(() => loadRunnerGuidance(config)).toThrow(/ENOENT/);
  });

  it("fails when the files are too large", () => {
    const config = runner({ "big.md": "x".repeat(MAX_RUNNER_GUIDANCE_BYTES + 1) });
    expect(() => loadRunnerGuidance(config)).toThrow(/limit is/);
  });

  it("fails when a custom template would drop it", () => {
    const guidance = [{ name: "g.md", content: "rule" }];
    expect(() => checkTemplate("no placeholder here", guidance)).toThrow(/runnerGuidance/);
    expect(() => checkTemplate("no placeholder here", [])).not.toThrow();
    expect(DEFAULT_TEMPLATE).toMatch(/review\.md$/);
  });
});
