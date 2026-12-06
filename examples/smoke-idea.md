# Idea: Greeting API

A tiny HTTP service with exactly one endpoint. It exists to check that the factory works
end to end, so it must stay as small as possible.

## What it does

- `GET /greet?name=Ann` answers `200` with the JSON body `{"message":"Hello, Ann!"}`.
- When `name` is missing or empty it answers `400` with `{"error":"name is required"}`.
- Any other path answers `404` with `{"error":"not found"}`.

## Hard limits

- Node.js 24 or newer and TypeScript, run directly by Node (no build step): the service
  runs on whatever `node` is installed, and no test checks its version. Only `node:http`,
  no web framework.
- Tests with the built-in `node:test` runner. Linting and formatting with Biome.
  Dev dependencies: only `@biomejs/biome`, `typescript` and `@types/node`.
- No database, no UI, no authentication, no configuration files beyond what the tools
  need, no logging library, no Docker, no CI.
- At most two tasks: project setup, then the endpoint with its tests.
- Every document stays short. A section that does not apply to this product says
  "Not applicable" in one line.

Users: developers who call the endpoint from a terminal with curl.
