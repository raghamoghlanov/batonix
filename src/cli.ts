#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "@langchain/langgraph";
import { Command as Cli } from "commander";
import { listAdapters } from "./adapters/registry.ts";
import { workspaceDir } from "./config.ts";
import { FactoryError } from "./orchestrator/errors.ts";
import { bold, dim, green, progress, red, yellow } from "./orchestrator/progress.ts";
import { isRoleId, ROLE_IDS } from "./orchestrator/role-ids.ts";
import { drive, handleInterrupt, inspect } from "./runner.ts";
import { Journal } from "./workspace/journal.ts";
import { initProject, resolveProject } from "./workspace/project.ts";

const cli = new Cli()
  .name("factory")
  .description("AI software factory: idea → PRD → architecture → code")
  .showHelpAfterError();

cli
  .command("run")
  .description("create a product repo from an idea and run the pipeline")
  .argument("<idea>", "markdown file with the idea")
  .option("-n, --name <name>", "project name (latin letters); defaults to the idea file name")
  .option("-w, --workspace <dir>", `where to create the product repo (default ${workspaceDir()})`)
  .action(async (idea: string, opts: { name?: string; workspace?: string }) => {
    const project = initProject(idea, opts);

    console.log(`${bold("▶")} ${project.slug}  ${dim(project.dir)}`);
    await drive(project, { projectDir: project.dir });
  });

cli
  .command("resume")
  .description("continue where it stopped (after a crash, rate limit, login or block)")
  .argument("[project]", "project path or name")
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
      console.log(green("Pipeline already finished."));
    }
  });

for (const decision of ["approve", "reject"] as const) {
  cli
    .command(decision)
    .description(
      decision === "approve"
        ? "approve the current gate"
        : "send the gate's result back for rework",
    )
    .argument("[project]", "project path or name")
    .option("-m, --message <comment>", "what to fix (for reject)")
    .action(async (arg: string | undefined, opts: { message?: string }) => {
      const project = resolveProject(arg);
      const { interrupt } = await inspect(project);

      if (interrupt?.kind !== "gate") {
        throw new FactoryError("Fatal", "no gate is waiting for a decision (see factory status)");
      }

      if (decision === "reject" && !opts.message) {
        throw new FactoryError("Fatal", 'reject needs a comment: -m "what to fix"');
      }

      await drive(project, new Command({ resume: { decision, comment: opts.message } }));
    });
}

cli
  .command("abort")
  .description("stop a blocked or paused pipeline")
  .argument("[project]", "project path or name")
  .action(async (arg?: string) => {
    const project = resolveProject(arg);
    const { interrupt } = await inspect(project);

    if (!interrupt || interrupt.kind === "gate") {
      throw new FactoryError("Fatal", "abort only works for a pause/block. At a gate use reject.");
    }

    await drive(project, new Command({ resume: { action: "abort" } }));
  });

cli
  .command("status")
  .description("where the pipeline is now")
  .argument("[project]", "project path or name")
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
        entry.lastError && status !== "done" ? dim(`  last error: ${entry.lastError.kind}`) : "";

      console.log(`${mark} ${stage.padEnd(18)} ${status.padEnd(8)} attempt ${entry.attempt}${err}`);
    }

    for (const [gate, record] of Object.entries(values.gates ?? {})) {
      console.log(
        `${record.decision === "approved" ? green("✔") : yellow("↩")} gate ${gate.padEnd(13)} ${record.decision}${record.comment ? dim(`  «${record.comment}»`) : ""}`,
      );
    }

    if (interrupt) {
      console.log(
        `\n${yellow("⏸")} Waiting for: ${interrupt.kind === "gate" ? `decision on gate ${interrupt.gate}` : `${interrupt.kind} — ${interrupt.message}`}`,
      );
    } else if (snapshot.next.length > 0) {
      console.log(`\n${yellow("⏸")} Stopped before: ${snapshot.next.join(", ")} → factory resume`);
    } else if (Object.keys(journal).length) {
      console.log(`\n${green("■")} Pipeline finished`);
    }
  });

cli
  .command("logs")
  .description("what the agent did in a stage (from the raw CLI log)")
  .argument("<stage>", "role id, e.g. business-analyst")
  .argument("[project]", "project path or name")
  .option("-n, --lines <n>", "how many recent actions to show", "40")
  .action((stage: string, arg: string | undefined, opts: { lines: string }) => {
    if (!isRoleId(stage)) {
      throw new FactoryError("Fatal", `unknown role "${stage}". Roles: ${ROLE_IDS.join(", ")}`);
    }

    const project = resolveProject(arg);
    const file = join(project.factoryDir, "runs", `${stage}.jsonl`);

    if (!existsSync(file)) throw new FactoryError("Fatal", `no log: ${file}`);

    const lines: string[] = [];

    for (const raw of readFileSync(file, "utf8").split("\n")) {
      if (!raw.trim()) continue;

      const obj = JSON.parse(raw) as Record<string, unknown>;
      const message = obj.message as { content?: Array<Record<string, unknown>> } | undefined;

      if (obj.type === "system" && obj.subtype === "init")
        lines.push(dim(`── session ${String(obj.session_id)}`));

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

      if (obj.type === "result") lines.push(dim(`── result: ${String(obj.subtype)}`));
    }

    console.log(lines.slice(-Number(opts.lines)).join("\n"));
    console.log(dim(`\nfull log: ${file}`));
  });

cli
  .command("doctor")
  .description("check that agent CLIs are installed and use a subscription")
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
