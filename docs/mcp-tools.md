# MCP tools

The server (`src/mcp.ts`) loads one `graph.json` and speaks MCP over stdio.

```bash
pnpm mcp [graph.json]          # defaults to web/public/graph.json
CODEGRAPH_GRAPH=/abs/graph.json pnpm mcp
```

Register with Claude Code:

```bash
claude mcp add codegraph -- pnpm --dir /path/to/codegraph mcp /path/to/graph.json
```

## Staying in sync

The server holds the graph in memory, but it is not frozen at startup:

- Before every tool call it compares the graph file's mtime and reloads if it changed — so `pnpm extract` in another terminal takes effect immediately, with no restart.
- `reindex` re-parses the source tree from inside the server and rewrites the graph file, so an agent mid-task can refresh the map it is working from.

## Node resolution

Every tool that takes a `node` accepts, in order of preference:

1. an exact node id (`file:lib/utils.ts`, `sym:lib/utils.ts#cn`)
2. an exact file/folder path — resolves to the `File`/`Folder` node
3. an exact symbol name
4. a substring of a name or path

Ties are broken by degree (most-connected first). `node_info` reports how many other candidates matched, so an ambiguous answer is visible rather than silent.

---

## `graph_stats`

No parameters. Returns the indexed repo path, file count, extraction timestamp, whether the checker was used, and node/edge counts by type.

`typeAware: false` means `calls` edges were resolved by name — treat a missing call edge as "unknown", not "no such call". See [type-aware mode](../README.md#type-aware-mode).

```json
{
  "repo": "/Users/me/Code/repo-a",
  "files": 400,
  "generatedAt": "2026-08-03T06:09:13.425Z",
  "typeAware": false,
  "nodes": { "File": 400, "Function": 717, "Variable": 331, "Type": 215 },
  "edges": { "defines": 1291, "imports": 1217, "calls": 954, "renders": 599 }
}
```

## `search_nodes`

| Param | Type | Default |
|---|---|---|
| `query` | string | required |
| `type` | `Folder\|File\|Function\|Class\|Interface\|Type\|Enum\|Variable` | any |
| `limit` | 1–100 | 20 |

One tab-separated row per hit: `id`, type, label, file, degree.

```
sym:components/auth/sign-out-button.tsx#SignOutButton	Function	SignOutButton	components/auth/sign-out-button.tsx	degree=2
sym:app/actions/auth-actions.ts#signOutAction	Function	signOutAction	app/actions/auth-actions.ts	degree=1
```

## `node_info`

| Param | Type | Default |
|---|---|---|
| `node` | string | required |
| `limit` | 1–200 | 50 |

Direct neighbours, split into outgoing and incoming.

```
file:lib/utils.ts
File utils.ts — lib/utils.ts
ambiguous: 1 other match(es)

outgoing (1):
  -defines-> Function cn (lib/utils.ts)

incoming (27):
  <-contains- Folder lib
  <-imports- File components/ui/accordion.tsx
```

## `impact`

| Param | Type | Default |
|---|---|---|
| `node` | string | required |
| `direction` | `dependents` \| `dependencies` | `dependents` |
| `depth` | 1–6 | 2 |
| `limit` | 1–500 | 100 |

Breadth-first traversal over `imports`, `calls`, `renders`, `inherits`, `defines`. `dependents` walks incoming edges ("what breaks if I change this"), `dependencies` walks outgoing ("what does this rely on"). Results are grouped by depth.

```
dependents of Function cn (lib/utils.ts) (depth ≤ 2)
191 node(s), showing 8

  depth 1	File lib/utils.ts
  depth 1	Function Accordion (components/ui/accordion.tsx)
```

The count is a lower bound — see the resolution limits in the README.

## `hubs`

| Param | Type | Default |
|---|---|---|
| `type` | node type | all except `Folder` |
| `limit` | 1–100 | 20 |

Highest-degree nodes, i.e. the ones most expensive to change.

```
    95	File lib/order-domain.ts
    72	File components/ui/button.tsx
```

## `orphans`

| Param | Type | Default |
|---|---|---|
| `limit` | 1–500 | 50 |

`File` nodes with no incoming `imports` or `renders` edge. **Expect false positives**: framework entry points, Next.js route files (`page.tsx`, `layout.tsx`), config files and test setup are legitimately unreferenced. Verify before deleting anything.

## `reindex`

| Param | Type | Default |
|---|---|---|
| `repo` | string | the repo already indexed (`meta.repo`) |
| `exclude` | string[] | – |
| `types` | boolean | the mode the loaded graph used (`meta.typeAware`) |

Re-parses the source tree, writes the graph file, and swaps the in-memory index. Returns the before/after node and edge counts so a change is visible:

```
reindexed /Users/me/Code/repo-a
nodes 1854 -> 1861, edges 4625 -> 4640
written to /Users/me/Code/repo-a/graph.json
```

A bad path or an empty tree reports the problem and leaves the current graph loaded, so a mistyped `repo` cannot leave the server with nothing to answer from.
