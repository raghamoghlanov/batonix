import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { LimitWindow } from "@batonix/core/agent";
import { childEnv } from "@batonix/core/child-env";
import { BatonixError } from "@batonix/core/errors";
import type { LimitWindows } from "../cli-adapter.ts";
import { asRecord, lastLines } from "../process.ts";

/**
 * What `agy` says about the account without an agent turn, spending no quota:
 * the models it offers (`agy models`) and the quota left (`agy usage --json`).
 */

const execFileAsync = promisify(execFile);

/** For `agy usage` and `agy models`, which answer without an agent turn. */
const INFO_COMMAND_TIMEOUT_MS = 20_000;

// --- Models -------------------------------------------------------------------

export async function readModels(bin: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(bin, ["models"], {
      env: childEnv(),
      timeout: INFO_COMMAND_TIMEOUT_MS,
    });

    return parseModels(stdout);
  } catch (error) {
    throw new BatonixError("Fatal", `cannot list the agy models: ${modelsFailure(bin, error)}`);
  }
}

function modelsFailure(bin: string, error: unknown): string {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return `agy CLI not found (${bin})`;

  const stderr = (error as { stderr?: string }).stderr;

  return lastLines(stderr ?? String(error), null);
}

/** `agy models` prints one "<id>\t<display name>" line per model. */
export function parseModels(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((line) => line.split("\t")[0]?.trim() ?? "")
    .filter((id) => id && !id.includes(" "));
}

// --- Account quota ------------------------------------------------------------

/**
 * The account's limit windows from `agy usage --json`, which answers without an
 * agent turn and spends no quota. Undefined when agy cannot tell (not signed in).
 */
export async function readQuota(bin: string): Promise<LimitWindows | undefined> {
  try {
    return await readUsage(bin);
  } catch {
    return undefined;
  }
}

/** Why agy cannot run an agent: not installed or not signed in; undefined when it can. */
export async function signInProblem(bin: string): Promise<string | undefined> {
  try {
    const quota = await readUsage(bin);

    return quota ? undefined : "agy is not signed in";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return `agy CLI not found (${bin})`;

    return "agy is not signed in";
  }
}

async function readUsage(bin: string): Promise<LimitWindows | undefined> {
  const { stdout } = await execFileAsync(bin, ["usage", "--json"], {
    env: childEnv(),
    timeout: INFO_COMMAND_TIMEOUT_MS,
  });

  return parseQuota(JSON.parse(stdout));
}

/**
 * agy splits the quota into model groups, each with a 5-hour and a weekly
 * bucket: "gemini-5h", "3p-weekly" ("3p" = third-party: the Claude and GPT
 * models inside agy). Each bucket becomes a window named like Claude's, with
 * the provider and group in front: "antigravity_gemini_five_hour",
 * "antigravity_other_seven_day". The prefix keeps them apart from Claude's
 * "claude_five_hour", and `budget` in the pipeline yaml uses these names.
 */
export function parseQuota(output: unknown): LimitWindows | undefined {
  const data = asRecord(asRecord(asRecord(output).command).data);

  if (!Array.isArray(data.groups)) return undefined;

  const buckets = data.groups.flatMap((group) => {
    const groupBuckets = asRecord(group).buckets;

    return Array.isArray(groupBuckets) ? groupBuckets.map(asRecord) : [];
  });

  return Object.fromEntries(buckets.flatMap(limitWindow));
}

function limitWindow(bucket: Record<string, unknown>): Array<[string, LimitWindow]> {
  if (typeof bucket.id !== "string" || typeof bucket.remaining_fraction !== "number") return [];

  const resetsAt = Date.parse(String(bucket.reset_time)) / 1000;

  return [
    [
      windowName(bucket.id, bucket.window),
      {
        utilization: 1 - bucket.remaining_fraction,
        // An unused group reports the epoch: no reset is known.
        resetsAt: resetsAt > 0 ? resetsAt : undefined,
      },
    ],
  ];
}

const QUOTA_GROUPS: Record<string, string> = { gemini: "gemini", "3p": "other" };

const QUOTA_PERIODS: Record<string, string> = { "5h": "five_hour", weekly: "seven_day" };

/** A bucket agy adds later keeps its own id: "antigravity_<id>". */
function windowName(bucketId: string, period: unknown): string {
  const group = QUOTA_GROUPS[bucketId.split("-")[0] ?? ""];
  const window = QUOTA_PERIODS[String(period)];

  if (group && window) return `antigravity_${group}_${window}`;

  return `antigravity_${bucketId.replace(/[^a-z0-9]+/gi, "_")}`;
}
