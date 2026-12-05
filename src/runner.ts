import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command } from "@langchain/langgraph";
import { FactoryError, formatResetTime } from "./orchestrator/errors.ts";
import { openGraph } from "./orchestrator/graph.ts";
import { bold, cyan, dim, green, progress, red, yellow } from "./orchestrator/progress.ts";
import type {
  GateAnswer,
  GatePayload,
  InterruptPayload,
  PauseAnswer,
  PauseInfo,
} from "./orchestrator/state.ts";
import type { Project } from "./workspace/project.ts";

type ResumeValue = GateAnswer | PauseAnswer;

/** Where the graph currently stands, read from the SQLite checkpoint. */
export async function inspect(project: Project) {
  const { graph, config, close } = openGraph(project);
  try {
    const snapshot = await graph.getState(config);
    const interrupt = snapshot.tasks.flatMap((t) => t.interrupts ?? [])[0]?.value as
      | InterruptPayload
      | undefined;
    return { snapshot, interrupt, started: snapshot.createdAt !== undefined };
  } finally {
    close();
  }
}

/**
 * Runs the graph until it finishes or stops at an interrupt. Interactive in a
 * terminal (gates ask a/e/r/q); otherwise prints what to run next and exits.
 */
export async function drive(project: Project, input: unknown): Promise<void> {
  let next: unknown = input;
  while (true) {
    const { graph, config, close } = openGraph(project);
    try {
      // biome-ignore lint/suspicious/noExplicitAny: input is either initial state, null (resume) or a Command
      for await (const _ of await graph.stream(next as any, { ...config, streamMode: "updates" })) {
        // Progress is printed by the nodes themselves.
      }
    } catch (err) {
      reportError(project, err);
      process.exitCode = 1;
      return;
    } finally {
      close();
    }

    const { snapshot, interrupt } = await inspect(project);
    if (!interrupt) {
      if (snapshot.next.length === 0) {
        console.log(`\n${green("■")} Пайплайн завершён. Репозиторий продукта: ${project.dir}`);
      }
      return;
    }
    const answer = await handleInterrupt(project, interrupt, { autoContinue: false });
    if (!answer) return;
    next = new Command({ resume: answer });
  }
}

/** Decides how to answer an interrupt; returns undefined to stop and exit. */
export async function handleInterrupt(
  project: Project,
  payload: InterruptPayload,
  opts: { autoContinue: boolean },
): Promise<ResumeValue | undefined> {
  if (payload.kind === "gate") return askGate(project, payload);
  return askPause(project, payload, opts.autoContinue);
}

async function askGate(project: Project, gate: GatePayload): Promise<GateAnswer | undefined> {
  const files = gate.artifacts.map((a) => join(project.dir, a));
  console.log(
    `\n${yellow("⏸")} ${bold(`GATE ${gate.gate}`)}: результат этапа ${gate.stage} готов к проверке`,
  );
  for (const f of files) console.log(`   ${cyan(f)}`);
  if (!process.stdin.isTTY) {
    console.log(
      dim(
        `   Одобрить: factory approve ${project.slug}\n   Вернуть:  factory reject ${project.slug} -m "что исправить"`,
      ),
    );
    return undefined;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      const key = (await rl.question("   [a]pprove  [e]dit  [r]eject  [q]uit > "))
        .trim()
        .toLowerCase();
      if (key === "a") return { decision: "approve" };
      if (key === "r") {
        const comment = await rl.question("   Что исправить? > ");
        return { decision: "reject", comment };
      }
      if (key === "e") {
        const editor = process.env.VISUAL ?? process.env.EDITOR ?? "vi";
        spawnSync(editor, files, { stdio: "inherit", shell: true });
        console.log(dim("   Правки будут закоммичены как «правки заказчика» при одобрении."));
        continue;
      }
      if (key === "q") {
        console.log(dim(`   Пауза. Вернуться: factory resume ${project.slug}`));
        return undefined;
      }
    }
  } finally {
    rl.close();
  }
}

async function askPause(
  project: Project,
  pause: PauseInfo,
  autoContinue: boolean,
): Promise<PauseAnswer | undefined> {
  if (pause.kind === "rate_limit" || pause.kind === "auth") {
    if (autoContinue) return { action: "continue" };
    console.log(`\n${yellow("⏸")} ${pause.stage}: ${pause.message}`);
    if (pause.kind === "rate_limit") {
      console.log(
        dim(`   После ${formatResetTime(pause.resetsAt)} запусти: factory resume ${project.slug}`),
      );
    } else {
      console.log(dim(`   ${pause.hint ?? ""}\n   Потом: factory resume ${project.slug}`));
    }
    return undefined;
  }

  // `factory resume` on a blocked stage means "give it fresh attempts".
  if (autoContinue) return { action: "retry" };
  console.log(`\n${red("⛔")} ${bold(pause.stage)} заблокирован: ${pause.message}`);
  for (const p of pause.problems ?? []) console.log(`   - ${p}`);
  if (!process.stdin.isTTY) {
    console.log(
      dim(
        `   Ещё попытки: factory resume ${project.slug}   Остановить: factory abort ${project.slug}`,
      ),
    );
    return undefined;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const key = (await rl.question("   [r]etry (новые попытки)  [a]bort  [q]uit > "))
      .trim()
      .toLowerCase();
    if (key === "r") return { action: "retry" };
    if (key === "a") return { action: "abort" };
    return undefined;
  } finally {
    rl.close();
  }
}

function reportError(project: Project, err: unknown) {
  if (err instanceof FactoryError) {
    progress.error(`${err.kind}: ${err.message}`);
    if (err.hint) console.error(dim(`   ${err.hint}`));
  } else {
    progress.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  }
  console.error(dim(`   Состояние сохранено. После исправления: factory resume ${project.slug}`));
}
