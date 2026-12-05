# AI Software Factory

Идея → PRD → (дальше: архитектура → задачи → тесты → код → ревью → security).
Каждую роль выполняет готовый агентский CLI по **подписке** (сейчас — Claude Code),
без API-ключей. Оркестрация — граф LangGraph, состояние — SQLite (SqliteSaver).

## Установка

```bash
npm install
npm install-scripts approve better-sqlite3   # если npm предупредил про install scripts
npm link                                     # даёт команду `factory`
factory doctor                               # claude установлен, ключей API нет
```

## Использование

```bash
factory run ./idea.md --name habit-tracker   # создаёт ~/factory-workspace/habit-tracker и запускает пайплайн
factory status habit-tracker                 # где сейчас пайплайн
factory approve habit-tracker                # одобрить гейт
factory reject habit-tracker -m "что исправить"
factory resume habit-tracker                 # продолжить после сбоя / лимита / логина / блокировки
factory logs business-analyst habit-tracker  # что делал агент
```

В терминале `run` и `resume` спрашивают решение на гейте сами: `[a]pprove [e]dit [r]eject [q]uit`.

## Как устроено

| Где | Что |
|---|---|
| `roles/<id>.md` | роль: frontmatter (провайдер, модель, инструменты, входы/выходы, шаблон) + инструкция агенту |
| `templates/` | шаблоны артефактов (`prd.md`) и общие правила для агентов (`AGENTS.md`) |
| `pipelines/default.yaml` | папка workspace, лимиты, гейты, переопределение провайдера/модели по ролям |
| `src/orchestrator/graph.ts` | порядок этапов (граф LangGraph) |
| `src/orchestrator/nodes.ts` | узел роли (запуск агента, проверка, повторы, resume), гейт, пауза |
| `src/adapters/` | общий интерфейс `AgentAdapter` и `claude.ts` |

Репо продукта: `docs/` (артефакты), `AGENTS.md` (+ `CLAUDE.md` → симлинк), `.factory/`
(`checkpoints.db` — состояние графа, `journal.json` — сессии агентов для resume, `runs/` — логи).

**Resume на двух уровнях:** граф продолжает с последнего чекпоинта; прерванный этап
продолжает ту же сессию агента (`claude --resume`), а если её нет — откатывает git к
коммиту перед этапом и запускает заново.

## Добавить провайдера (Codex, Gemini)

1. Установить CLI и залогиниться подпиской.
2. `src/adapters/<id>.ts` по образцу `claude.ts`.
3. Зарегистрировать в `src/adapters/registry.ts`.
4. Указать `provider: <id>` у ролей (в `roles/*.md` или `pipelines/default.yaml`).

## Разработка

```bash
npm run check   # biome check --write + tsc
npm test        # vitest
```
