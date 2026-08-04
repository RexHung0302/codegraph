# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

codegraph extracts a TS/JS/Vue repo into a node/edge graph (`graph.json`), then serves it two ways: a WebGL viewer for humans, an MCP server for agents. There is no database and no backend — the graph is one JSON file passed between three independent pieces.

## Layout

| Path | Role |
|---|---|
| `src/extract.ts` | CLI extractor. ts-morph AST walk → `graph.json`. The only place that knows about source languages. |
| `src/mcp.ts` | MCP server over stdio. Reads `graph.json`, never parses source. |
| `web/src/main.ts` | Viewer. graphology + sigma + ForceAtlas2 worker. |
| `web/public/graph.json` | Default extractor output. Git-ignored — regenerate, never commit. |
| `docs/graph-schema.md` | The contract between the three pieces. Update it when the shape changes. |
| `tests/` | vitest suite; `tests/fixtures/` are tiny repos the extractor runs against. |

## Commands

```bash
pnpm extract <repo> [--out f] [--exclude a,b] [--types]   # produce a graph
pnpm dev                                        # viewer on :5173
pnpm mcp [graph.json]                           # MCP server on stdio
pnpm test                                       # vitest, 52 cases
npx tsc --noEmit
```

There is no linter config. `pnpm test` and `npx tsc --noEmit` must both pass before any change is considered done.

`tests/fixtures/` holds three miniature repos — a React app with tsconfig `paths`, a Vue CLI style app with no tsconfig and a pug template, and a `types-app` whose re-export and same-name method exist only to pin `--types` behaviour. They exist to pin behaviour that is easy to break silently: alias resolution, SFC parsing, `renders` edges, edge dedup, determinism. When you change extraction, add a fixture case rather than adjusting an assertion to match new output.

## How to verify a change

Type-checking is not enough — extraction bugs type-check fine and silently produce a wrong graph.

- **Extractor changes**: re-run `pnpm extract` on at least one React repo and one Vue repo (and, when touching resolution, once more with `--types`: it must only add edges, never remove any), and compare the per-type edge counts printed at the end against the previous run. A change that drops `imports` or `renders` to near zero is the classic regression; that is how the alias and Vue bugs were caught.
- **MCP changes**: drive the server with a real MCP client over stdio (`@modelcontextprotocol/sdk` `Client` + `StdioClientTransport`) and call the affected tool. Do not assert from reading the code.
- **Viewer changes**: take a screenshot with Playwright and check the console is error-free. HTTP 200 proves nothing — a WebGL canvas can be blank.

## Conventions

- ESM only, `.js`-less relative imports resolved by the bundler/tsx.
- No comments that restate the code. Comment the *why* — especially every heuristic, since most of this file's logic is approximation (see `sfcTemplateTags`, the `@/`→`src` fallback, the default-import fallback).
- Keep `src/extract.ts` free of viewer concerns and `web/` free of parsing concerns; they communicate only through the documented schema.

## Traps

- **Extraction accuracy is name-based, not type-based.** Before "fixing" a missing call edge, check whether it is dynamic dispatch or a re-export — those are known unsupported cases, not bugs.
- **Alias resolution has four independent sources** (root tsconfig, referenced tsconfigs, bundler config, `@/`→`src` fallback). When imports come out low on a repo, print the resolved aliases first; that is almost always the cause.
- **Vue SFCs are parsed as virtual `.ts`/`.tsx` files.** Their AST positions do not map back to the `.vue` file, so never report line numbers from an SFC.
- **`--exclude generated` matters.** Indexing generated clients (Prisma, GraphQL codegen) swamps the graph with `Type` nodes; if a graph looks like noise, check for that before blaming the layout.
- The viewer loads the entire JSON into memory; do not add per-node work that scales worse than linear.
