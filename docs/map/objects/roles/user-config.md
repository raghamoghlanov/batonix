---
type: object
cluster: roles
universe: live
status: verified
verified: 2026-12-16 @ c31a8cf
entity: packages/core/src/user-config.ts
description: The user's ~/.batonix/config.yaml, written by batonix configure.
---

# User config

The user's own settings, `~/.batonix/config.yaml` (or `$BATONIX_CONFIG`), laid over the bundled
`default.yaml` key by key.

## Why this shape

The file holds only what differs from `default.yaml`, so a later Batonix release can change
the other defaults and the user gets them. It is written in place, keeping the user's
comments and keys `configure` does not cover, and through a temporary file and a rename, so a
killed run never leaves half a file.

## Shape

- `userConfigFile()`, `readUserConfig()` (undefined when the file does not exist).
  `packages/core/src/user-config.ts:34-48`
- `mergeSettings(base, overlay)`: mappings merge, other values replace, `null` removes a
  bundled key. `packages/core/src/user-config.ts:55-73`
- `saveUserConfig(answers)`: writes only overrides, drops empty mappings, writes atomically.
  `packages/core/src/user-config.ts:78-100`

## Connected to

- **owns:** `ConfigAnswers`, `AgentAnswer`
- **owned-by:** `@batonix/core`
- **joins:** [pipeline-settings](pipeline-settings.md) (the overlay it reads)
- **looks-like-but-is-not:** `$BATONIX_PIPELINE`, which replaces both files instead of
  overlaying.

## If you change this

- **Hits:** `apps/cli/src/configure.ts` (asks the questions that fill `ConfigAnswers`),
  `apps/cli/tests/configure.test.ts`, `packages/core/tests/user-config.test.ts`; existing user
  files on disk.
- **Does not hit:** product repos; tests and fake runs (they set `$BATONIX_PIPELINE`).

## Surfaces

| Surface | Role |
|---|---|
| `batonix configure` | Writes |
| [pipeline-settings](pipeline-settings.md) | Reads |
| The user | Edits by hand |

## See

- Source: `packages/core/src/user-config.ts`
