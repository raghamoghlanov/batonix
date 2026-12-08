import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelOption, ProviderId } from "@batonix/core/agent";
import { resetPipelineConfigCache } from "@batonix/core/config";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parse as parseYamlString } from "yaml";
import { type Choice, PromptCancelled, type Prompter } from "../src/prompts.ts";

/** Claude: aliases with an effort flag; agy: the effort is part of the model id. */
const options: Record<string, ModelOption[]> = {
  claude: [
    {
      label: "opus",
      efforts: ["low", "high"],
      effortRequired: false,
      choose: (effort) => ({ model: "opus", effort }),
    },
  ],
  antigravity: [
    {
      label: "gemini-4-neon",
      efforts: ["low", "high"],
      effortRequired: true,
      choose: (effort) => ({ model: `gemini-4-neon-${effort}` }),
    },
  ],
};

vi.mock("@batonix/adapters/registry", () => ({
  listAdapters: () =>
    (["claude", "antigravity"] as ProviderId[]).map((id) => ({
      id,
      modelOptions: async () => options[id],
    })),
}));

const { configure } = await import("../src/configure.ts");

/** Leaves the prompt as Ctrl+C, Ctrl+D or Esc do. */
const CANCEL = Symbol("cancel");

type Answer = string | string[] | boolean | typeof CANCEL;

/**
 * Answers the questions in order. A select answer is the start of the chosen
 * item's name, so a test reads like the menu the human sees.
 */
function scriptedPrompter(answers: Answer[]): Prompter & { asked: string[] } {
  const asked: string[] = [];
  const next = (message: string): Answer => {
    asked.push(message);

    if (answers.length === 0) throw new Error(`no answer left for "${message}"`);

    const answer = answers.shift() as Answer;

    if (answer === CANCEL) throw new PromptCancelled();

    return answer;
  };

  return {
    asked,
    select: async <T>(message: string, choices: Choice<T>[]) =>
      pick(choices, next(message), message),
    input: async (message: string) => String(next(message)),
    checkbox: async <T>(message: string, choices: Array<Choice<T>>) => {
      const names = next(message) as string[];

      return choices.filter((choice) => names.includes(choice.name)).map((choice) => choice.value);
    },
    confirm: async (message: string) => Boolean(next(message)),
  };
}

function pick<T>(choices: Choice<T>[], answer: Answer, message: string): T {
  const choice = choices.find((candidate) => candidate.name.startsWith(String(answer)));

  if (!choice) throw new Error(`"${message}" has no choice "${String(answer)}"`);

  return choice.value;
}

let file = "";

beforeEach(() => {
  file = join(mkdtempSync(join(tmpdir(), "batonix-configure-")), "config.yaml");
  process.env.BATONIX_CONFIG = file;
  delete process.env.BATONIX_PIPELINE;
  resetPipelineConfigCache();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("batonix configure", () => {
  it("saves what differs from default.yaml", async () => {
    const prompter = scriptedPrompter([
      "~/ws",
      ...["claude", "opus", "high"],
      ...Array(6).fill("the default"), // product-strategist … tech-lead
      ...["its own", "antigravity", "gemini-4-neon", "low"], // qa
      "the default", // developer
      ...["its own", "claude", "other", "claude-opus-5-5", "the CLI's default"], // reviewer
      ["prd"],
      "Save",
    ]);

    expect(await configure(prompter)).toBe("saved");

    expect(parseYamlString(readFileSync(file, "utf8"))).toEqual({
      workspace: "~/ws",
      defaults: { agent: "claude/opus", effort: "high" },
      roles: {
        "product-strategist": { agent: null },
        "business-analyst": { agent: null },
        architect: { agent: null },
        "tech-lead": { agent: null },
        qa: { agent: "antigravity/gemini-4-neon-low" },
        reviewer: { agent: "claude/claude-opus-5-5" },
      },
      gates: { arch: false },
    });
  });

  it("does not ask for an effort when the model has none, and saves nothing on quit", async () => {
    options.claude?.push({
      label: "haiku",
      efforts: [],
      effortRequired: false,
      choose: () => ({ model: "haiku" }),
    });

    const prompter = scriptedPrompter([
      "~/batonix-workspace",
      ...["claude", "haiku"],
      ...Array(9).fill("the default"),
      ["prd", "arch"],
      "Quit without saving",
    ]);

    expect(await configure(prompter)).toBe("discarded");
    expect(prompter.asked.some((message) => message.includes("haiku effort"))).toBe(false);
    expect(() => readFileSync(file)).toThrow();
  });

  it("lets a part be changed again before saving, starting from the new answers", async () => {
    const prompter = scriptedPrompter([
      "~/ws",
      ...["claude", "opus", "high"],
      ...Array(9).fill("the default"),
      ["prd", "arch"],
      ...["Change a part", "default agent", "claude", "opus", "low"],
      "Save",
    ]);

    expect(await configure(prompter)).toBe("saved");
    expect(parseYamlString(readFileSync(file, "utf8"))).toMatchObject({
      defaults: { agent: "claude/opus", effort: "low" },
    });
  });

  it("starts the effort question from the current effort, not from the first one", async () => {
    const defaults: unknown[] = [];
    const prompter = scriptedPrompter([
      "~/ws",
      ...["claude", "opus", "the CLI's default"],
      ...Array(9).fill("the default"),
      ["prd"],
      "Quit",
    ]);
    const select = prompter.select;

    prompter.select = (message, choices, defaultValue) => {
      if (message.includes("effort")) defaults.push(defaultValue);

      return select(message, choices, defaultValue);
    };

    await configure(prompter);

    expect(defaults).toHaveLength(1);
    expect(typeof defaults[0]).toBe("symbol");
  });

  it.each([
    ["at the first question", [CANCEL]],
    ["in the middle", ["~/ws", "claude", CANCEL]],
    [
      "at the final menu",
      ["~/ws", "claude", "opus", "high", ...Array(9).fill("the default"), ["prd"], CANCEL],
    ],
  ])("leaves the file alone when cancelled %s", async (_when, answers) => {
    expect(await configure(scriptedPrompter(answers as Answer[]))).toBe("cancelled");
    expect(() => readFileSync(file)).toThrow();
  });
});
