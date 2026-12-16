# TypeScript

Compiler rules and the conventions the compiler cannot enforce. The options themselves live
in [packages/typescript-config/base.json](../../packages/typescript-config/base.json).

- `strict` mode; no `any` (use `unknown` and narrow, or a precise type).
- Only erasable syntax (`erasableSyntaxOnly`): no `enum`, `namespace` or constructor
  parameter properties. For a closed set of values use an `as const` array and a union
  type (see `packages/core/src/role-ids.ts`).
- Import local files with the `.ts` extension: `import { x } from "./x.ts"`.
- Use `import type` for type-only imports.
- Role ids are `RoleId`, never a plain `string`. A new role needs both
  `packages/assets/roles/<id>.md` and an entry in `ROLE_IDS` (`packages/core/src/role-ids.ts`);
  `packages/orchestrator/tests/roles.test.ts` checks they match.
