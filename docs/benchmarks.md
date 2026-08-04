# Benchmarks and cost

## What it costs, and what it saves

The context numbers below are **measured** on a 400-file Next.js app (the one in the benchmark table as Repo A). The time and session numbers are **estimates** derived from them — they are a model, not a stopwatch, and your mileage will differ.

### Measured: context spent answering the same question

Bytes are what lands in the model's context. Tokens are bytes ÷ 4, the usual English/code approximation.

| Question | Without codegraph | With codegraph | Ratio |
|---|---|---|---|
| Who imports `lib/utils.ts` directly? | 1 grep, 1.6 KB (~410 tok) | 1 `node_info`, ~1 KB (~250 tok) | ~1.6× — **grep is fine here** |
| Full depth-2 blast radius of `lib/utils.ts` (110 files) | 27 greps (1 + one per hit), output grows with each round | 1 `impact`, 5.9 KB (~1.5k tok) | **27 tool calls → 1** |
| Which files actually matter in this repo? | read the 6 biggest files, 29.7 KB (~7.4k tok) | 1 `hubs`, 369 B (~92 tok) | **~80×** |
| Index the repo | – | 0.8 s, once | – |

The graph itself is 871 KB on disk and **never enters the context** — the agent queries it and receives only the answer.

The honest read: for a single "who calls this" question, grep is competitive. The gap opens on **transitive** questions and **orientation** questions, which are exactly the ones you ask at the start of a refactor.

### Estimated: a medium refactor, with and without

Scenario — change the signature of a util used across a 400-file app. Assumptions are stated so you can substitute your own.

| Phase | Without codegraph | With codegraph | Basis |
|---|---|---|---|
| Find every call site | ~15 min, 8–15 tool calls, ~10k tok | ~2 min, 2 tool calls, ~2k tok | measured ratios above |
| Miss rate on the first pass | 1–3 sites (dynamic/re-exported) | same misses, but the count is visible up front | codegraph does not fix dynamic dispatch |
| Decide scope / plan the change | ~20 min | ~5 min, `impact` gives the number immediately | estimate |
| Verify nothing was missed | re-grep, ~5k tok | re-run `reindex`, diff the graph, ~1k tok | estimate |
| **Context burned** | **~25–40k tokens** | **~5–8k tokens** | sum of the above |
| **Sessions** | often 2 — the first fills up mid-refactor | usually 1 | at a 200k window, exploration is what fills it |

Where the saving actually comes from: exploration output is *noise-heavy* — grep returns whole matching lines you mostly discard, and each round pushes earlier instructions further out of attention. A graph query returns the answer at roughly the size of the answer.

Where it does **not** help: writing the code, judging whether the refactor is a good idea, or catching anything that only exists at runtime.

## Benchmarks

Measured on an M-series Mac, extraction only. Repos are anonymised; A/C are the shapes most people will recognise.

| Repo | Kind | Files | Nodes | Edges | Time |
|---|---|---|---|---|---|
| Repo A | Next.js app | 400 | 1,853 | 4,624 | 0.8s |
| Repo B | TypeScript service | 1,610 | 8,093 | 10,455 | 4.7s |
| Repo C | React + Vite SPA | 332 | 1,291 | 2,837 | 0.5s |
| Repo D | Vue 2 CLI, pug templates | 176 | 604 | 1,210 | 0.4s |
| Repo E | Vue 2 CLI admin | 137 | 721 | 1,175 | 0.3s |

---

Back to the [README](../README.md) · usage patterns in [recipes.md](recipes.md).
