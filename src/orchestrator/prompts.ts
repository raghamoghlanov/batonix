import type { RoleSpec } from "./roles.ts";

/**
 * Layer 4: the concrete instruction for one run of a role. Layers 1–3 (AGENTS.md,
 * role file, template) are delivered separately.
 */
export function taskPrompt(
  role: RoleSpec,
  opts: { feedback?: string; problems?: string[] },
): string {
  const lines = [
    `Ты выполняешь этап «${role.title}» автоматизированной software factory.`,
    "Рабочая папка — корень репозитория продукта. Общие правила проекта — в AGENTS.md.",
    "",
  ];
  if (role.inputs.length) {
    lines.push("Сначала прочитай входные документы:", ...role.inputs.map((i) => `- ${i}`), "");
  }
  if (role.outputs.length) {
    lines.push("Результат работы — файлы:", ...role.outputs.map((o) => `- ${o}`));
    if (role.template) {
      lines.push(
        `Структура документа — строго по шаблону .factory/templates/${role.template}:`,
        "сохрани все заголовки «## …» дословно и заполни каждую секцию.",
      );
    }
    lines.push("");
  }
  if (opts.feedback) {
    lines.push(
      "ВАЖНО: заказчик вернул предыдущую версию на доработку. Его комментарий:",
      `> ${opts.feedback.replaceAll("\n", "\n> ")}`,
      "Прочитай текущую версию документа и доработай её с учётом комментария.",
      "",
    );
  }
  if (opts.problems?.length) {
    lines.push(
      "Предыдущая попытка не прошла автоматическую проверку:",
      ...opts.problems.map((p) => `- ${p}`),
      "",
    );
  }
  lines.push(
    "Работай автономно: вопросы задавать некому. Неясности фиксируй в документе (раздел открытых вопросов).",
    "В конце ответь кратко (до 5 строк): что сделано и какие файлы созданы.",
  );
  return lines.join("\n");
}

export function interruptedPrompt(): string {
  return [
    "Твою работу прервали (сбой или перезапуск оркестратора).",
    "Проверь, что уже сделано в файлах, и доведи задачу до конца.",
    "В конце ответь кратко: что сделано и какие файлы созданы.",
  ].join("\n");
}

export function qualityPrompt(problems: string[]): string {
  return [
    "Автоматическая проверка результата не прошла:",
    ...problems.map((p) => `- ${p}`),
    "Исправь документ, чтобы все проблемы ушли. Остальное не меняй без необходимости.",
  ].join("\n");
}
