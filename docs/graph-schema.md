# graph.json schema

One JSON object, written by `pnpm extract`. Consumed by the viewer (`web/`) and the MCP server (`src/mcp.ts`).

```jsonc
{
  "meta": {
    "repo": "/abs/path/to/repo",       // what was indexed
    "files": 400,                       // source files parsed
    "nodes": 1853,
    "edges": 4624,
    "generatedAt": "2026-08-03T06:09:13.425Z",
    "typeAware": true                   // optional; present only for `--types` runs
  },
  "nodes": [
    { "id": "folder:lib",              "label": "lib",      "type": "Folder", "file": "lib" },
    { "id": "file:lib/utils.ts",       "label": "utils.ts", "type": "File",   "file": "lib/utils.ts" },
    { "id": "sym:lib/utils.ts#cn",     "label": "cn",       "type": "Function", "file": "lib/utils.ts" }
  ],
  "edges": [
    { "source": "file:lib/utils.ts", "target": "sym:lib/utils.ts#cn", "type": "defines" }
  ]
}
```

## Node ids

| Prefix | Form | Notes |
|---|---|---|
| `folder:` | `folder:<repo-relative dir>` | no trailing slash |
| `file:` | `file:<repo-relative path>` | includes the extension |
| `sym:` | `sym:<repo-relative path>#<name>` | `name` is the declared identifier as written |

Ids are stable across runs for unchanged code, so two graphs of the same repo can be diffed directly.

`file` is repo-relative on every node type, which makes it the join key back to the working tree.

## Node types

`Folder`, `File`, `Function`, `Class`, `Interface`, `Type`, `Enum`, `Variable`

A `const` initialised with an arrow function or function expression is typed `Function`, not `Variable`. Destructuring patterns keep their source text as the label (e.g. `{ handlers, auth }`), so they are one node, not several.

## Edge types

| Type | Source → target | Produced by |
|---|---|---|
| `contains` | folder → folder / file | directory walk |
| `defines` | file → symbol | top-level declarations |
| `imports` | file → file | `import` declarations, after alias resolution |
| `calls` | symbol (or file) → symbol | call expressions; source is the nearest enclosing named declaration, falling back to the file |
| `renders` | file → symbol / file | JSX elements with a capitalised tag; a `.vue` file importing another `.vue` file |
| `inherits` | class → class / interface | `extends`, `implements` |

`meta.typeAware` says how `calls`, `renders` and `inherits` targets were resolved: absent or `false` means by name, `true` means the TypeScript checker resolved them first with the name-based path as fallback. Same repo, same node ids either way — a type-aware graph is a superset of the name-based one, so the two are still diffable.

Edges are deduplicated on `(source, target, type)`, so the graph carries no call counts — one `calls` edge means "at least one call site".

Self-edges are dropped.

## Guarantees and non-guarantees

- Every `source` and `target` refers to a node present in `nodes`.
- The graph is directed and may contain cycles (circular imports show up as real cycles).
- Absence of an edge is **not** evidence of absence in the code: see the resolution limits in the README.
