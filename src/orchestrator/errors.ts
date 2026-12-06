/**
 * Error classes the orchestrator reacts to. Every adapter maps its CLI's own
 * failures onto these, so the graph handles all providers the same way.
 *
 * RateLimit   – subscription window exhausted → pause until reset, then `factory resume`
 * Transient   – network / crash / timeout     → retry with backoff, resuming the agent session
 * AuthExpired – CLI needs a fresh login        → pause with the adapter's login hint
 * QualityFail – artifact or checks invalid     → retry the same session with concrete feedback
 * Exhausted   – attempts used up               → pause as "blocked", a human decides
 * Fatal       – broken config / missing CLI    → stop the graph; fix and `factory resume`
 */
export type ErrorKind =
  | "RateLimit"
  | "Transient"
  | "AuthExpired"
  | "QualityFail"
  | "Exhausted"
  | "Fatal";

export interface FactoryErrorInfo {
  kind: ErrorKind;
  message: string;
  /** Unix seconds when a rate limit window resets. */
  resetsAt?: number;
  /** What the human should do (e.g. how to log in). */
  hint?: string;
  /** Finer-grained reason, e.g. "session_not_found". */
  code?: string;
}

export class FactoryError extends Error {
  readonly kind: ErrorKind;
  readonly resetsAt?: number;
  readonly hint?: string;
  readonly code?: string;

  constructor(
    kind: ErrorKind,
    message: string,
    opts: Omit<FactoryErrorInfo, "kind" | "message"> = {},
  ) {
    super(message);
    this.name = `FactoryError(${kind})`;
    this.kind = kind;
    this.resetsAt = opts.resetsAt;
    this.hint = opts.hint;
    this.code = opts.code;
  }

  toInfo(): FactoryErrorInfo {
    return {
      kind: this.kind,
      message: this.message,
      resetsAt: this.resetsAt,
      hint: this.hint,
      code: this.code,
    };
  }
}

/** "15:30", or "Tue 9 Dec 15:30" when the reset is more than a day away (the weekly window). */
export function formatResetTime(resetsAt?: number): string {
  if (!resetsAt) return "unknown";

  const date = new Date(resetsAt * 1000);
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

  if (resetsAt * 1000 - Date.now() < DAY_MS) return time;

  const day = date.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

  return `${day} ${time}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
