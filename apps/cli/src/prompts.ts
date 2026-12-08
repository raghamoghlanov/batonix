import { emitKeypressEvents } from "node:readline";
import { checkbox, confirm, input, select } from "@inquirer/prompts";

/**
 * Terminal questions for the interactive commands (`configure`, `remove`).
 * They go through a `Prompter`, so tests answer them from a script. Ctrl+C,
 * Ctrl+D (a closed input) or Esc at any question is a `PromptCancelled`.
 */

export interface Choice<T> {
  name: string;
  value: T;
}

export interface Prompter {
  select<T>(message: string, choices: Choice<T>[], defaultValue?: T): Promise<T>;
  input(message: string, defaultValue?: string): Promise<string>;
  checkbox<T>(message: string, choices: Array<Choice<T> & { checked: boolean }>): Promise<T[]>;
  confirm(message: string, defaultValue: boolean): Promise<boolean>;
}

/** The human left a question (Ctrl+C, Ctrl+D, Esc). */
export class PromptCancelled extends Error {
  constructor() {
    super("prompt cancelled");
    this.name = "PromptCancelled";
  }
}

/** The real terminal prompts. */
export function inquirerPrompter(): Prompter {
  return {
    select: (message, choices, defaultValue) =>
      ask((context) => select({ message, choices, default: defaultValue, pageSize: 15 }, context)),
    input: (message, defaultValue) =>
      ask((context) => input({ message, default: defaultValue }, context)),
    checkbox: (message, choices) => ask((context) => checkbox({ message, choices }, context)),
    confirm: (message, defaultValue) =>
      ask((context) => confirm({ message, default: defaultValue }, context)),
  };
}

/**
 * Runs one inquirer prompt. Ctrl+C and Ctrl+D (a closed input) end it with
 * `ExitPromptError`; Esc aborts it through its signal (`AbortPromptError`).
 */
async function ask<T>(prompt: (context: { signal: AbortSignal }) => Promise<T>): Promise<T> {
  const escPressed = new AbortController();
  const onKey = (_text: string, key?: { name?: string }) => {
    if (key?.name === "escape") escPressed.abort();
  };

  emitKeypressEvents(process.stdin);
  process.stdin.on("keypress", onKey);

  try {
    return await prompt({ signal: escPressed.signal });
  } catch (error) {
    throw isPromptExit(error) ? new PromptCancelled() : error;
  } finally {
    process.stdin.off("keypress", onKey);
  }
}

function isPromptExit(error: unknown): boolean {
  return error instanceof Error && ["ExitPromptError", "AbortPromptError"].includes(error.name);
}
