/**
 * codegraph MCP server — exposes an extracted graph.json over stdio so an agent
 * can ask structural questions ("who calls this?", "what breaks if I change it?")
 * instead of grepping.
 *
 * Usage: codegraph-mcp [graph.json]   (or set CODEGRAPH_GRAPH)
 */
import fs from 'node:fs'
import path from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { extractGraph } from './extract.js'

interface GNode {
  id: string
  label: string
  type: string
  file?: string
}
interface GEdge {
  source: string
  target: string
  type: string
}
interface GraphFile {
  meta: {
    repo: string
    files: number
    nodes: number
    edges: number
    generatedAt: string
    typeAware?: boolean
  }
  nodes: GNode[]
  edges: GEdge[]
}

const graphPath = path.resolve(
  process.argv[2] ?? process.env.CODEGRAPH_GRAPH ?? 'web/public/graph.json',
)
if (!fs.existsSync(graphPath)) {
  console.error(`codegraph: graph not found at ${graphPath}\nRun: pnpm extract <repo> --out ${graphPath}`)
  process.exit(1)
}

interface Index {
  graph: GraphFile
  byId: Map<string, GNode>
  outgoing: Map<string, GEdge[]>
  incoming: Map<string, GEdge[]>
  mtimeMs: number
}

function buildIndex(graph: GraphFile, mtimeMs: number): Index {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const outgoing = new Map<string, GEdge[]>()
  const incoming = new Map<string, GEdge[]>()
  for (const e of graph.edges) {
    ;(outgoing.get(e.source) ?? outgoing.set(e.source, []).get(e.source)!).push(e)
    ;(incoming.get(e.target) ?? incoming.set(e.target, []).get(e.target)!).push(e)
  }
  return { graph, byId, outgoing, incoming, mtimeMs }
}

const loadFromDisk = () =>
  buildIndex(JSON.parse(fs.readFileSync(graphPath, 'utf8')), fs.statSync(graphPath).mtimeMs)

let index = loadFromDisk()

/**
 * Pick up a graph re-extracted behind our back. Called before every tool so
 * `pnpm extract` in another terminal takes effect without restarting the server.
 */
function refreshIfStale(): boolean {
  const mtimeMs = fs.statSync(graphPath).mtimeMs
  if (mtimeMs === index.mtimeMs) return false
  index = loadFromDisk()
  console.error(`codegraph: reloaded ${graphPath} (${index.graph.meta.nodes} nodes)`)
  return true
}

const graphOf = () => index.graph
const degree = (id: string) =>
  (index.outgoing.get(id)?.length ?? 0) + (index.incoming.get(id)?.length ?? 0)

const describe = (id: string) => {
  const n = index.byId.get(id)
  if (!n) return id
  return n.type === 'File' || n.type === 'Folder' ? `${n.type} ${n.file}` : `${n.type} ${n.label} (${n.file})`
}

/** Resolve a user-supplied name / path / node id to candidate node ids. */
function resolve(query: string, type?: string): GNode[] {
  const q = query.toLowerCase()
  if (index.byId.has(query)) return [index.byId.get(query)!]
  const exactPath: GNode[] = [] // a path query should resolve to the file itself
  const exact: GNode[] = []
  const partial: GNode[] = []
  for (const n of index.graph.nodes) {
    if (type && n.type !== type) continue
    const label = n.label.toLowerCase()
    const file = (n.file ?? '').toLowerCase()
    if (file === q && (n.type === 'File' || n.type === 'Folder')) exactPath.push(n)
    else if (label === q || file === q) exact.push(n)
    else if (label.includes(q) || file.includes(q)) partial.push(n)
  }
  const rank = (a: GNode[]) => a.sort((x, y) => degree(y.id) - degree(x.id))
  if (exactPath.length) return [...rank(exactPath), ...rank(exact)]
  return exact.length ? rank(exact) : rank(partial)
}

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] })

const server = new McpServer({ name: 'codegraph', version: '0.1.0' })

server.registerTool(
  'graph_stats',
  {
    title: 'Graph stats',
    description:
      'Summary of the indexed repository: node and edge counts by type, when it was extracted. Call this first to see which repo is loaded.',
    inputSchema: {},
  },
  async () => {
    refreshIfStale()
    const nodes: Record<string, number> = {}
    for (const n of graphOf().nodes) nodes[n.type] = (nodes[n.type] ?? 0) + 1
    const edges: Record<string, number> = {}
    for (const e of graphOf().edges) edges[e.type] = (edges[e.type] ?? 0) + 1
    return text(
      JSON.stringify(
        {
          repo: graphOf().meta.repo,
          files: graphOf().meta.files,
          generatedAt: graphOf().meta.generatedAt,
          // tells the caller how much to trust call edges: name-based or checker-backed
          typeAware: graphOf().meta.typeAware ?? false,
          nodes,
          edges,
        },
        null,
        2,
      ),
    )
  },
)

server.registerTool(
  'search_nodes',
  {
    title: 'Search nodes',
    description:
      'Find symbols or files by name substring. Use this to turn a human name ("LoginForm", "auth.ts") into node ids for the other tools.',
    inputSchema: {
      query: z.string().describe('name or path substring, case-insensitive'),
      type: z.enum(['Folder', 'File', 'Function', 'Class', 'Interface', 'Type', 'Enum', 'Variable']).optional(),
      limit: z.number().int().min(1).max(100).default(20),
    },
  },
  async ({ query, type, limit }) => {
    refreshIfStale()
    const hits = resolve(query, type).slice(0, limit)
    if (!hits.length) return text(`no match for "${query}"`)
    return text(
      hits.map((n) => `${n.id}\t${n.type}\t${n.label}\t${n.file ?? ''}\tdegree=${degree(n.id)}`).join('\n'),
    )
  },
)

server.registerTool(
  'node_info',
  {
    title: 'Node info',
    description:
      'Direct neighbours of one node: what it defines, imports, calls, renders, and who does the same to it. Use for "what is this file/symbol connected to".',
    inputSchema: {
      node: z.string().describe('node id, or a name/path to resolve'),
      limit: z.number().int().min(1).max(200).default(50),
    },
  },
  async ({ node, limit }) => {
    refreshIfStale()
    const hits = resolve(node)
    if (!hits.length) return text(`no match for "${node}"`)
    const n = hits[0]
    const out = (index.outgoing.get(n.id) ?? []).slice(0, limit).map((e) => `  -${e.type}-> ${describe(e.target)}`)
    const inc = (index.incoming.get(n.id) ?? []).slice(0, limit).map((e) => `  <-${e.type}- ${describe(e.source)}`)
    return text(
      [
        `${n.id}`,
        `${n.type} ${n.label}${n.file ? ` — ${n.file}` : ''}`,
        `ambiguous: ${hits.length - 1} other match(es)`,
        '',
        `outgoing (${index.outgoing.get(n.id)?.length ?? 0}):`,
        ...out,
        '',
        `incoming (${index.incoming.get(n.id)?.length ?? 0}):`,
        ...inc,
      ].join('\n'),
    )
  },
)

server.registerTool(
  'impact',
  {
    title: 'Impact analysis',
    description:
      'Transitive dependents ("what breaks if I change X") or dependencies ("what does X rely on"). Follows imports/calls/renders/inherits edges. Ask this before editing a shared module.',
    inputSchema: {
      node: z.string().describe('node id, or a name/path to resolve'),
      direction: z.enum(['dependents', 'dependencies']).default('dependents'),
      depth: z.number().int().min(1).max(6).default(2),
      limit: z.number().int().min(1).max(500).default(100),
    },
  },
  async ({ node, direction, depth, limit }) => {
    refreshIfStale()
    const hits = resolve(node)
    if (!hits.length) return text(`no match for "${node}"`)
    const start = hits[0]
    const follow = new Set(['imports', 'calls', 'renders', 'inherits', 'defines'])
    const seen = new Map<string, number>([[start.id, 0]])
    let frontier = [start.id]
    for (let d = 1; d <= depth; d++) {
      const next: string[] = []
      for (const id of frontier) {
        const edges = direction === 'dependents' ? (index.incoming.get(id) ?? []) : (index.outgoing.get(id) ?? [])
        for (const e of edges) {
          if (!follow.has(e.type)) continue
          const other = direction === 'dependents' ? e.source : e.target
          if (seen.has(other)) continue
          seen.set(other, d)
          next.push(other)
        }
      }
      frontier = next
      if (!frontier.length) break
    }
    seen.delete(start.id)
    const rows = [...seen]
      .sort((a, b) => a[1] - b[1] || describe(a[0]).localeCompare(describe(b[0])))
      .slice(0, limit)
      .map(([id, d]) => `  depth ${d}\t${describe(id)}`)
    return text(
      [
        `${direction} of ${describe(start.id)} (depth ≤ ${depth})`,
        `${seen.size} node(s)${seen.size > limit ? `, showing ${limit}` : ''}`,
        '',
        ...rows,
      ].join('\n'),
    )
  },
)

server.registerTool(
  'hubs',
  {
    title: 'Hub nodes',
    description:
      'Most-connected nodes, i.e. the files or symbols that are risky to change. Use to orient yourself in an unfamiliar repo.',
    inputSchema: {
      type: z.enum(['Folder', 'File', 'Function', 'Class', 'Interface', 'Type', 'Enum', 'Variable']).optional(),
      limit: z.number().int().min(1).max(100).default(20),
    },
  },
  async ({ type, limit }) => {
    refreshIfStale()
    const rows = graphOf().nodes
      .filter((n) => (type ? n.type === type : n.type !== 'Folder'))
      .sort((a, b) => degree(b.id) - degree(a.id))
      .slice(0, limit)
      .map((n) => `  ${String(degree(n.id)).padStart(4)}\t${describe(n.id)}`)
    return text(rows.join('\n'))
  },
)

server.registerTool(
  'orphans',
  {
    title: 'Unreferenced files',
    description:
      'Files nobody imports or renders — dead-code candidates. Entry points and route files legitimately appear here, so verify before deleting.',
    inputSchema: { limit: z.number().int().min(1).max(500).default(50) },
  },
  async ({ limit }) => {
    refreshIfStale()
    const rows = graphOf().nodes
      .filter((n) => n.type === 'File')
      .filter((n) => !(index.incoming.get(n.id) ?? []).some((e) => e.type === 'imports' || e.type === 'renders'))
      .slice(0, limit)
      .map((n) => `  ${n.file}`)
    return text(`${rows.length} file(s) with no incoming imports/renders:\n${rows.join('\n')}`)
  },
)


server.registerTool(
  'reindex',
  {
    title: 'Re-extract the repository',
    description:
      'Re-parse the source tree and reload the graph in place, so edits made since the last extraction are visible. Call this after changing code; the other tools also pick up a graph re-extracted from the command line automatically.',
    inputSchema: {
      repo: z.string().optional().describe('repo path; defaults to the one already indexed'),
      exclude: z.array(z.string()).optional().describe('extra directory names to skip'),
      types: z
        .boolean()
        .optional()
        .describe(
          'resolve through the type checker (slower, more memory); defaults to whatever the loaded graph used',
        ),
    },
  },
  async ({ repo, exclude, types }) => {
    const target = repo ?? graphOf().meta.repo
    const before = { nodes: graphOf().meta.nodes, edges: graphOf().meta.edges }
    let graph
    try {
      graph = extractGraph({ repo: target, exclude, types: types ?? graphOf().meta.typeAware, quiet: true })
    } catch (err) {
      return text(`reindex failed for ${target}: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (graph.meta.files === 0) return text(`no source files found under ${target} — nothing written`)
    fs.writeFileSync(graphPath, JSON.stringify(graph))
    index = buildIndex(graph, fs.statSync(graphPath).mtimeMs)
    return text(
      `reindexed ${target}\n` +
        `nodes ${before.nodes} -> ${graph.meta.nodes}, edges ${before.edges} -> ${graph.meta.edges}\n` +
        `written to ${graphPath}`,
    )
  },
)

await server.connect(new StdioServerTransport())
console.error(`codegraph MCP ready — ${graphOf().meta.nodes} nodes from ${graphOf().meta.repo}`)
