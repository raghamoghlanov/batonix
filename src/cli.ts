import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "@langchain/langgraph";
import { Command as Cli } from "commander";
import { listAdapters } from "./adapters/registry.ts";
import { workspaceDir } from "./config.ts";
import { FactoryError } from "./orchestrator/errors.ts";
import { bold, dim, green, progress, red, yellow } from "./orchestrator/progress.ts";
import { drive, handleInterrupt, inspect } from "./runner.ts";
import { Journal } from "./workspace/journal.ts";
import { initProject, resolveProject } from "./workspace/project.ts";

const cli = new Cli()
  .name("factory")
  .description("AI software factory: идея → PRD → архитектура → код")
  .showHelpAfterError();

cli
  .command("run")
  .description("создать репо продукта из идеи и запустить пайплайн")
  .argument("<idea>", "markdown-файл с идеей")
  .option("-n, --name <name>", "имя проекта (латиницей), по умолчанию — имя файла идеи")
  .option("-w, --workspace <dir>", `где создать репо продукта (по умолчанию ${workspaceDir()})`)
  .action(async (idea: string, opts: { name?: string; workspace?: string }) => {
    const project = initProject(idea, opts);
    console.log(`${bold("▶")} ${project.slug}  ${dim(project.dir)}`);
    await drive(project, { projectDir: project.dir });
  });

cli
  .command("resume")
  .description("продолжить с места остановки (после сбоя, лимита, логина или блокировки)")
  .argument("[project]", "путь или имя проекта")
  .action(async (arg?: string) => {
    const project = resolveProject(arg);
    const { snapshot, interrupt, started } = await inspect(project);
    if (!started) {
      // Project was created but the graph never got its first checkpoint.
      await drive(project, { projectDir: project.dir });
    } else if (interrupt) {
      const answer = await handleInterrupt(project, interrupt, { autoContinue: true });
      if (answer) await drive(project, new Command({ resume: answer }));
    } else if (snapshot.next.length > 0) {
      await drive(project, null);
    } else {
      console.log(green("Пайплайн уже завершён."));
    }
  });

for (const decision of ["approve", "reject"] as const) {
  cli
    .command(decision)
    .description(
      decision === "approve" ? "одобрить текущий гейт" : "вернуть результат гейта на доработку",
    )
    .argument("[project]", "путь или имя проекта")
    .option("-m, --message <comment>", "что исправить (для reject)")
    .action(async (arg: string | undefined, opts: { message?: string }) => {
      const project = resolveProject(arg);
      const { interrupt } = await inspect(project);
      if (interrupt?.kind !== "gate") {
        throw new FactoryError(
          "Fatal",
          "сейчас нет гейта, ожидающего решения (см. factory status)",
        );
      }
      if (decision === "reject" && !opts.message) {
        throw new FactoryError("Fatal", 'для reject нужен комментарий: -m "что исправить"');
      }
      await drive(project, new Command({ resume: { decision, comment: opts.message } }));
    });
}

cli
  .command("abort")
  .description("остановить пайплайн, заблокированный или стоящий на паузе")
  .argument("[project]", "путь или имя проекта")
  .action(async (arg?: string) => {
    const project = resolveProject(arg);
    const { interrupt } = await inspect(project);
    if (!interrupt || interrupt.kind === "gate") {
      throw new FactoryError(
        "Fatal",
        "abort работает только для паузы/блокировки. На гейте используй reject.",
      );
    }
    await drive(project, new Command({ resume: { action: "abort" } }));
  });

cli
  .command("status")
  .description("где сейчас пайплайн")
  .argument("[project]", "путь или имя проекта")
  .action(async (arg?: string) => {
    const project = resolveProject(arg);
    const { snapshot, interrupt } = await inspect(project);
    const values = snapshot.values as {
      stages?: Record<string, string>;
      gates?: Record<string, { decision: string; comment?: string }>;
    };
    const journal = new Journal(project).all();
    console.log(`${bold(project.slug)}  ${dim(project.dir)}\n`);
    for (const [stage, entry] of Object.entries(journal)) {
      const status = values.stages?.[stage] ?? entry.status;
      const mark = status === "done" ? green("✔") : status === "blocked" ? red("⛔") : yellow("◐");
      const err =
        entry.lastError && status !== "done"
          ? dim(`  последняя ошибка: ${entry.lastError.kind}`)
          : "";
      console.log(`${mark} ${stage.padEnd(18)} ${status.padEnd(8)} попытка ${entry.attempt}${err}`);
    }
    for (const [gate, record] of Object.entries(values.gates ?? {})) {
      console.log(
        `${record.decision === "approved" ? green("✔") : yellow("↩")} gate ${gate.padEnd(13)} ${record.decision}${record.comment ? dim(`  «${record.comment}»`) : ""}`,
      );
    }
    if (interrupt) {
      console.log(
        `\n${yellow("⏸")} Ожидает: ${interrupt.kind === "gate" ? `решения по гейту ${interrupt.gate}` : `${interrupt.kind} — ${interrupt.message}`}`,
      );
    } else if (snapshot.next.length > 0) {
      console.log(
        `\n${yellow("⏸")} Остановлен перед: ${snapshot.next.join(", ")} → factory resume`,
      );
    } else if (Object.keys(journal).length) {
      console.log(`\n${green("■")} Пайплайн завершён`);
    }
  });

cli
  .command("logs")
  .description("что делал агент на этапе (из сырого лога CLI)")
  .argument("<stage>", "id роли, например business-analyst")
  .argument("[project]", "путь или имя проекта")
  .option("-n, --lines <n>", "сколько последних действий показать", "40")
  .action((stage: string, arg: string | undefined, opts: { lines: string }) => {
    const project = resolveProject(arg);
    const file = join(project.factoryDir, "runs", `${stage}.jsonl`);
    if (!existsSync(file)) throw new FactoryError("Fatal", `лога нет: ${file}`);
    const lines: string[] = [];
    for (const raw of readFileSync(file, "utf8").split("\n")) {
      if (!raw.trim()) continue;
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const message = obj.message as { content?: Array<Record<string, unknown>> } | undefined;
      if (obj.type === "system" && obj.subtype === "init")
        lines.push(dim(`── сессия ${String(obj.session_id)}`));
      for (const block of message?.content ?? []) {
        if (obj.type === "assistant" && block.type === "tool_use") {
          const input = (block.input ?? {}) as Record<string, unknown>;
          lines.push(
            `▸ ${String(block.name)} ${String(input.file_path ?? input.command ?? input.pattern ?? "")}`,
          );
        } else if (obj.type === "assistant" && block.type === "text") {
          lines.push(String(block.text).trim());
        }
      }
      if (obj.type === "result") lines.push(dim(`── результат: ${String(obj.subtype)}`));
    }
    console.log(lines.slice(-Number(opts.lines)).join("\n"));
    console.log(dim(`\nполный лог: ${file}`));
  });

cli
  .command("doctor")
  .description("проверить, что агентские CLI установлены и работают по подписке")
  .action(async () => {
    let ok = true;
    for (const adapter of listAdapters()) {
      console.log(bold(adapter.id));
      for (const check of await adapter.doctor()) {
        ok &&= check.ok;
        console.log(`  ${check.ok ? green("✔") : red("✘")} ${check.name}  ${dim(check.detail)}`);
      }
    }
    console.log(`\nworkspace: ${workspaceDir()}`);
    process.exitCode = ok ? 0 : 1;
  });

try {
  await cli.parseAsync();
} catch (err) {
  if (err instanceof FactoryError) {
    progress.error(err.message);
    process.exitCode = 1;
  } else {
    throw err;
  }
}
