import { describe, expect, it } from "vitest";
import {
  discussionPrompt,
  interruptedPrompt,
  qualityPrompt,
  type StageBrief,
  taskPrompt,
} from "../src/roles/prompts.ts";

const conversation = { replyFormat: "Reply with your questions." };

const brief: StageBrief = {
  inputs: ["docs/00-idea-raw.md"],
  outputs: ["docs/00-idea.md"],
  notes: [],
};

describe("prompts of a conversation", () => {
  it("ends the task with the reply format instead of working alone", () => {
    const plain = taskPrompt("Product Strategist", brief, {});
    const talking = taskPrompt("Product Strategist", { ...brief, conversation }, {});

    expect(plain).toContain("there is no one to ask");
    expect(talking).not.toContain("there is no one to ask");
    expect(talking).toContain("Reply with your questions.");
  });

  it("presents feedback as the customer's answer", () => {
    const feedback = "For teams\nof five";
    const prompt = taskPrompt("Product Strategist", { ...brief, conversation }, { feedback });

    expect(prompt).toContain("The customer answered your last reply:\n> For teams\n> of five");
    expect(prompt).not.toContain("sent the previous version back");
  });

  it("asks for the full reply again after an answer, a failed check or a crash", () => {
    expect(discussionPrompt("For teams", conversation)).toContain("> For teams");

    for (const prompt of [
      discussionPrompt("For teams", conversation),
      qualityPrompt(["missing section"], conversation),
      interruptedPrompt(conversation),
    ]) {
      expect(prompt).toContain("Reply with your questions.");
    }

    expect(qualityPrompt(["missing section"])).not.toContain("Reply with your questions.");
  });
});
