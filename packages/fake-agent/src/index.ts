import { join } from "node:path";

/** Absolute path of the fake `claude` executable, for BATONIX_CLAUDE_BIN. */
export const FAKE_CLAUDE_BIN = join(import.meta.dirname, "fake-claude.ts");
