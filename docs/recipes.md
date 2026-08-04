# Everyday recipes

Concrete things this is actually useful for, in rough order of payoff.

### 1. Size up a change before you start

You are asked to change a shared util. Is it a 10-minute job or a two-day one?

```bash
pnpm extract .
pnpm mcp &   # then ask your agent, or read the numbers yourself
```

`impact` on `lib/utils.ts` at depth 2 returned **191 dependents** on a 400-file app. That is the difference between "quick fix" and "needs a plan", and you know it before writing any code.

### 2. Land in an unfamiliar repo

New job, new client, inherited project. Run the extractor, open the viewer, then call `hubs`. The top ten files by degree are the ones worth reading first — they are where the codebase's actual decisions live. The folder clusters in the viewer show you the module boundaries nobody documented.

### 3. Give your coding agent a map

Registered as an MCP server, an agent stops grepping and starts asking. "What calls `getCurrentUser`?" becomes one `node_info` call instead of three greps and a guess. This matters most on repos too big to fit in a context window.

```bash
claude mcp add codegraph -- pnpm --dir /path/to/codegraph mcp /path/to/graph.json
```

### 4. Find dead code before a cleanup sprint

`orphans` lists files with no incoming `imports`/`renders`. Filter out your framework's entry points (route files, config, tests) and what remains is a real deletion candidate list — with the caveat that dynamic imports are invisible, so verify each one.

### 5. Check whether a design-system component is actually used

`renders` edges count component usage across JSX and Vue SFCs. Before deprecating `<Button>`, `node_info` tells you how many files render it. Before adding a "reusable" component, `hubs --type File` tells you whether the last three were ever reused.

### 6. Review a dependency change with your eyes

Extract before and after a refactor, and diff the two `graph.json` files. Node ids are stable for unchanged code, so the diff is exactly the structural change — new imports, removed calls, a module that quietly gained fifteen dependents.

```bash
pnpm extract . --out /tmp/before.json
git switch my-refactor && pnpm extract . --out /tmp/after.json
diff <(jq -S .edges /tmp/before.json) <(jq -S .edges /tmp/after.json)
```

### 7. Spot the architecture drifting

Run it monthly and watch the hub list. When a `utils.ts` climbs from 30 to 95 connections, it has stopped being a utility and become a hidden god-module. Graphs make that visible far earlier than code review does.

---

Back to the [README](../README.md) · cost comparison in [benchmarks.md](benchmarks.md).
