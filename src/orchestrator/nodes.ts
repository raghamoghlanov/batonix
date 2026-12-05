import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { interrupt } from "@langchain/langgraph";
import { getAdapter } from "../adapters/registry.ts";
import { gateEnabled, loadPipelineConfig } from "../config.ts";
import { commitAll, headSha, resetTo, roleAuthor } from "../workspace/git.ts";
import { Journal } from "../workspace/journal.ts";
import { projectAt } from "../workspace/project.ts";
import { FactoryError, formatResetTime } from "./errors.ts";
import { progress } from "./progress.ts";
import { interruptedPrompt, qualityPrompt, taskPrompt } from "./prompts.ts";
import type { RoleId } from "./role-ids.ts";
import { loadRole } from "./roles.ts";
import type {
  FactoryStateT,
  FactoryUpdate,
  GateAnswer,
  GatePayload,
  PauseAnswer,
  PauseInfo,
} from "./state.ts";
import { validateArtifact } from "./validate.ts";

const BACKOFF_SECONDS = [5, 20, 60];

/**
 * A graph node that runs one role through its agent until the artifact passes
 * validation. Never calls interrupt() itself: when it needs a human it returns
 * `pause`, and the graph routes to the shared pause node.
 */
export function makeRoleNode(roleId: RoleId, nextStateOnSuccess: string) {
  return async (state: FactoryStateT): Promise<FactoryUpdate> => {
    const project = projectAt(state.projectDir);
    const role = loadRole(roleId);
    const adapter = getAdapter(role.provider);
    const journal = new Journal(project);
    const config = loadPipelineConfig();
    const who = `${adapter.id}/${role.model ?? "default"}`;

    const templatePath = role.template
      ? join(project.factoryDir, "templates", role.template)
      : undefined;

    const pause = (info: Omit<PauseInfo, "stage">): FactoryUpdate => ({
      pause: { ...info, stage: roleId },
      stages: { [roleId]: info.kind === "blocked" ? "blocked" : "paused" },
    });

    let entry = journal.get(roleId);
    let mode: "fresh" | "interrupted" | "quality";

    if (entry?.status === "running") {
      // The node died or paused mid-stage last time: continue, don't restart.
      mode = entry.problems?.length ? "quality" : "interrupted";
      progress.stageStart(roleId, who, `continuing (attempt ${entry.attempt}/${role.maxAttempts})`);
    } else {
      entry = journal.set(roleId, {
        status: "running",
        sessionId: randomUUID(),
        sessionStarted: false,
        headBefore: headSha(project.dir),
        attempt: 1,
        transientRetries: 0,
      });

      mode = "fresh";
      progress.stageStart(roleId, who);
    }

    const startedAt = Date.now();

    while (true) {
      if (entry.attempt > role.maxAttempts) {
        return pause({
          kind: "blocked",
          message: `${role.title}: ${role.maxAttempts} attempts failed validation`,
          problems: entry.problems,
        });
      }

      const resume = entry.sessionStarted && adapter.capabilities.resume;

      const prompt = !resume
        ? taskPrompt(role, { feedback: state.feedback[roleId], problems: entry.problems })
        : mode === "quality"
          ? qualityPrompt(entry.problems ?? [])
          : interruptedPrompt();

      let error: FactoryError | undefined;
      let done = false;

      for await (const event of adapter.run({
        role: roleId,
        cwd: project.dir,
        prompt,
        systemPrompt: role.instructions,
        model: role.model,
        allowedTools: role.allowedTools,
        timeoutMs: role.timeoutMs,
        sessionId: entry.sessionId,
        resume,
        logFile: join(project.factoryDir, "runs", `${roleId}.jsonl`),
      })) {
        progress.agentEvent(event);

        if (event.type === "session" && !entry.sessionStarted) {
          entry = journal.update(roleId, { sessionStarted: true, sessionId: event.sessionId });
        } else if (event.type === "done") {
          done = true;
        } else if (event.type === "error") {
          error = event.error;
        }
      }

      if (!done && !error)
        error = new FactoryError("Transient", "the agent exited without a result");

      if (error) {
        entry = journal.update(roleId, { lastError: error.toInfo() });

        if (error.kind === "RateLimit") {
          return pause({
            kind: "rate_limit",
            message: `${adapter.id} subscription limit, resets at ${formatResetTime(error.resetsAt)}`,
            resetsAt: error.resetsAt,
          });
        }

        if (error.kind === "AuthExpired") {
          return pause({ kind: "auth", message: error.message, hint: adapter.loginHint });
        }

        if (error.kind === "Fatal") throw error;

        // Transient
        if (error.code === "session_not_found") {
          // Can't continue the session: roll back its partial work and start clean.
          resetTo(project.dir, entry.headBefore);
          entry = journal.update(roleId, { sessionId: randomUUID(), sessionStarted: false });

          progress.retry(
            roleId,
            "agent session lost: resetting to the pre-stage commit and starting over",
          );

          mode = "fresh";
          continue;
        }

        if (entry.transientRetries >= config.defaults.transient_retries) {
          return pause({
            kind: "blocked",
            message: `${role.title}: repeated agent failure: ${error.message}`,
          });
        }

        const wait = BACKOFF_SECONDS[entry.transientRetries] ?? 60;

        entry = journal.update(roleId, { transientRetries: entry.transientRetries + 1 });
        progress.retry(roleId, `failure (${error.message}), retrying in ${wait}s`);
        await sleep(wait * 1000);
        mode = "interrupted";
        continue;
      }

      // The agent says it's done; the orchestrator checks for itself.
      const problems = role.outputs.flatMap((o) => validateArtifact(project.dir, o, templatePath));

      if (problems.length === 0) {
        commitAll(
          project.dir,
          `factory(${roleId}): ${role.outputs.join(", ")}`,
          roleAuthor(roleId),
        );

        journal.update(roleId, { status: "done", problems: undefined, lastError: undefined });
        progress.stageDone(roleId, who, startedAt, role.outputs);

        return {
          stages: { [roleId]: "done" },
          feedback: { [roleId]: "" },
          pause: null,
          next: nextStateOnSuccess,
        };
      }

      entry = journal.update(roleId, { attempt: entry.attempt + 1, problems });
      progress.retry(roleId, `validation failed: ${problems.join("; ")}`);
      mode = "quality";
    }
  };
}

/** Human-in-the-loop checkpoint: the graph stops until `factory approve|reject`. */
export function makeGateNode(gate: {
  id: string;
  stage: RoleId;
  artifacts: string[];
  onApprove: string;
}) {
  return (state: FactoryStateT): FactoryUpdate => {
    const at = new Date().toISOString();

    if (!gateEnabled(gate.id)) {
      return {
        gates: { [gate.id]: { decision: "approved", auto: true, at } },
        next: gate.onApprove,
      };
    }

    const payload: GatePayload = {
      kind: "gate",
      gate: gate.id,
      stage: gate.stage,
      artifacts: gate.artifacts,
    };

    const answer = interrupt<GatePayload, GateAnswer>(payload);

    // The human may have edited the documents while the graph was paused.
    commitAll(projectAt(state.projectDir).dir, `gate(${gate.id}): customer edits`);

    if (answer.decision === "approve") {
      return { gates: { [gate.id]: { decision: "approved", at } }, next: gate.onApprove };
    }

    const comment = answer.comment?.trim() || "The customer rejected the result without a comment.";

    return {
      gates: { [gate.id]: { decision: "rejected", comment, at } },
      feedback: { [gate.stage]: comment },
      next: gate.stage,
    };
  };
}

/** Shared stop for rate limits, expired logins and blocked stages. */
export function pauseNode(state: FactoryStateT): FactoryUpdate {
  const info = state.pause;

  if (!info) return { next: "__end__" };

  const answer = interrupt<PauseInfo, PauseAnswer>(info);

  if (answer.action === "abort") return { pause: null, next: "__end__" };

  if (info.kind === "blocked" && answer.action === "retry") {
    const journal = new Journal(projectAt(state.projectDir));

    if (journal.get(info.stage)) journal.update(info.stage, { attempt: 1, transientRetries: 0 });
  }

  return { pause: null, next: info.stage };
}
