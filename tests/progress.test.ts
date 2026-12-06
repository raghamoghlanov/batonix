import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { progress } from "../src/orchestrator/progress.ts";

let printed: string[] = [];

beforeEach(() => {
  printed = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => printed.push(line));
  progress.stageStart("architect", "claude/opus");
  progress.agentStarted("/ws/plants");
  printed = [];
});

afterEach(() => {
  progress.agentStopped();
  vi.restoreAllMocks();
});

describe("progress output for agent events", () => {
  it("shows tool paths relative to the agent's folder", () => {
    progress.agentEvent({ type: "tool", name: "Read", detail: "/ws/plants/docs/01-prd.md" });
    progress.agentEvent({ type: "tool", name: "Bash", detail: "cd /ws/plants; ls" });

    expect(printed).toEqual(["    ▸ Read docs/01-prd.md", "    ▸ Bash cd .; ls"]);
  });

  it("shows the first line of what the agent says", () => {
    progress.agentEvent({ type: "text", text: "Reading the PRD first.\nThen the UX spec." });

    expect(printed).toEqual(["    › Reading the PRD first."]);
  });

  it("reports a limit status only when it changes, with the share used", () => {
    const warning = { type: "rate_limit" as const, status: "allowed_warning", utilization: 0.82 };

    progress.agentEvent(warning);
    progress.agentEvent(warning);
    progress.agentEvent({ type: "rate_limit", status: "allowed" });

    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatch(/subscription limit: allowed_warning, 82% used/);
  });

  it("shows up to three lines of the agent's final reply", () => {
    progress.agentEvent({
      type: "done",
      summary: "Wrote the PRD.\n\nFive stories.\nTwo open questions.\nMore.",
    });

    expect(printed).toEqual([
      "    ↳ Wrote the PRD.\n    ↳ Five stories.\n    ↳ Two open questions.",
    ]);
  });
});
