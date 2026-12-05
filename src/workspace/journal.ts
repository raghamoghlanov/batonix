import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FactoryErrorInfo } from "../orchestrator/errors.ts";
import type { RoleId } from "../orchestrator/roles/role-ids.ts";
import type { Project } from "./project.ts";

/**
 * Level-2 resume. LangGraph checkpoints only at node boundaries, so a stage that
 * dies halfway would restart from scratch. The journal is written *during* a
 * stage: which agent session is running, where git was before it started and
 * how many attempts were used. A re-run of the node reads it and continues the
 * same session instead of starting over.
 */
export interface JournalEntry {
  status: "running" | "done";
  sessionId: string;
  /** True once the CLI confirmed the session exists (so --resume is possible). */
  sessionStarted: boolean;
  /** git HEAD before the stage started: rollback point if the session is lost. */
  headBefore: string;
  attempt: number;
  transientRetries: number;
  /** Validation problems of the last attempt, sent back as feedback. */
  problems?: string[];
  lastError?: FactoryErrorInfo;
  updatedAt: string;
}

type JournalData = Record<string, JournalEntry>;

export class Journal {
  private readonly file: string;

  constructor(project: Project) {
    this.file = join(project.factoryDir, "journal.json");
  }

  private read(): JournalData {
    return existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, "utf8")) as JournalData)
      : {};
  }

  get(stage: RoleId): JournalEntry | undefined {
    return this.read()[stage];
  }

  all(): JournalData {
    return this.read();
  }

  set(stage: RoleId, entry: Omit<JournalEntry, "updatedAt">): JournalEntry {
    const data = this.read();
    const full = { ...entry, updatedAt: new Date().toISOString() };

    data[stage] = full;
    writeFileSync(this.file, `${JSON.stringify(data, null, 2)}\n`);

    return full;
  }

  update(stage: RoleId, patch: Partial<JournalEntry>): JournalEntry {
    const current = this.get(stage);

    if (!current) throw new Error(`journal: no entry for ${stage}`);

    return this.set(stage, { ...current, ...patch });
  }
}
