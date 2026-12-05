import { spawn } from "node:child_process";

/**
 * API keys that would silently switch an agent CLI from the subscription
 * login to pay-as-you-go API billing. Stripped from every child process.
 */
const API_KEY_VARS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
];

export function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };

  for (const name of API_KEY_VARS) delete env[name];

  return env;
}

export function runCommand(
  bin: string,
  args: string[],
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env: childEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
    });

    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });

    child.once("error", () => resolve({ ok: false, stdout, stderr }));
    child.once("close", (code) => resolve({ ok: code === 0, stdout, stderr }));
  });
}
