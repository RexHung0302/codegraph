import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { extractGraph } from '../src/extract.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const graphPath = path.join(os.tmpdir(), `codegraph-test-${process.pid}.json`)

let client: Client

/** Call a tool and return its text payload. */
async function call(name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as {
    content: Array<{ type: string; text: string }>
  }
  return res.content.map((c) => c.text).join('\n')
}

beforeAll(async () => {
  const graph = extractGraph({ repo: path.join(root, 'tests/fixtures/react-app'), quiet: true })
  fs.writeFileSync(graphPath, JSON.stringify(graph))

  client = new Client({ name: 'codegraph-tests', version: '0.0.0' })
  await client.connect(
    new StdioClientTransport({
      command: 'npx',
      args: ['tsx', 'src/mcp.ts', graphPath],
      cwd: root,
    }),
  )
}, 60_000)

afterAll(async () => {
  await client?.close()
  fs.rmSync(graphPath, { force: true })
})

describe('server contract', () => {
  it('exposes every documented tool', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort()
    expect(names).toEqual([
      'graph_stats',
      'hubs',
      'impact',
      'node_info',
      'orphans',
      'reindex',
      'search_nodes',
    ])
  })

  it('gives every tool a description an agent can route on', async () => {
    for (const t of (await client.listTools()).tools) {
      expect(t.description, t.name).toBeTruthy()
      expect(t.description!.length, t.name).toBeGreaterThan(40)
    }
  })
})

describe('graph_stats', () => {
  it('reports the loaded repo and its counts', async () => {
    const stats = JSON.parse(await call('graph_stats'))
    expect(stats.repo).toContain('react-app')
    expect(stats.nodes.File).toBe(4)
    expect(stats.edges.imports).toBeGreaterThan(0)
    expect(stats.edges.renders).toBeGreaterThan(0)
  })
})

describe('search_nodes', () => {
  it('finds a symbol by substring', async () => {
    expect(await call('search_nodes', { query: 'cn' })).toContain('sym:src/lib/utils.ts#cn')
  })

  it('filters by node type', async () => {
    const out = await call('search_nodes', { query: 'Panel', type: 'Class' })
    expect(out).toContain('sym:src/components/Panel.tsx#Panel')
    expect(out).not.toContain('file:src/components/Panel.tsx')
  })

  it('honours limit', async () => {
    const out = await call('search_nodes', { query: 's', limit: 2 })
    expect(out.trim().split('\n')).toHaveLength(2)
  })

  it('says so when nothing matches', async () => {
    expect(await call('search_nodes', { query: 'zzz-not-here' })).toContain('no match')
  })
})

describe('node_info', () => {
  it('resolves a path to the File node, not a symbol inside it', async () => {
    const out = await call('node_info', { node: 'src/lib/utils.ts' })
    expect(out.split('\n')[0]).toBe('file:src/lib/utils.ts')
  })

  it('lists both directions', async () => {
    const out = await call('node_info', { node: 'src/lib/utils.ts' })
    expect(out).toContain('-defines-> Function cn')
    expect(out).toContain('<-imports- File src/components/Button.tsx')
  })

  it('flags ambiguity instead of hiding it', async () => {
    expect(await call('node_info', { node: 'Panel' })).toMatch(/ambiguous: \d+ other match/)
  })
})

describe('impact', () => {
  it('finds transitive dependents', async () => {
    const out = await call('impact', { node: 'src/lib/utils.ts', direction: 'dependents', depth: 3 })
    expect(out).toContain('src/components/Button.tsx')
    expect(out).toContain('src/components/Panel.tsx')
  })

  it('walks the other way for dependencies', async () => {
    const out = await call('impact', { node: 'src/components/Panel.tsx', direction: 'dependencies', depth: 2 })
    expect(out).toContain('src/lib/utils.ts')
  })

  it('respects depth', async () => {
    const shallow = await call('impact', { node: 'sym:src/lib/utils.ts#cn', depth: 1 })
    const deep = await call('impact', { node: 'sym:src/lib/utils.ts#cn', depth: 4 })
    const count = (s: string) => Number(s.match(/(\d+) node\(s\)/)![1])
    expect(count(deep)).toBeGreaterThan(count(shallow))
  })
})

describe('staying fresh', () => {
  it('picks up a graph re-extracted behind its back', async () => {
    const vue = extractGraph({ repo: path.join(root, 'tests/fixtures/vue-app'), quiet: true })
    fs.writeFileSync(graphPath, JSON.stringify(vue))
    const stats = JSON.parse(await call('graph_stats'))
    expect(stats.repo).toContain('vue-app')

    // put the react graph back for the remaining assertions
    const react = extractGraph({ repo: path.join(root, 'tests/fixtures/react-app'), quiet: true })
    fs.writeFileSync(graphPath, JSON.stringify(react))
    expect(JSON.parse(await call('graph_stats')).repo).toContain('react-app')
  })

  it('reindexes on demand and reports the delta', async () => {
    const out = await call('reindex', { repo: path.join(root, 'tests/fixtures/vue-app') })
    expect(out).toContain('reindexed')
    expect(out).toMatch(/nodes \d+ -> \d+/)
    expect(JSON.parse(await call('graph_stats')).repo).toContain('vue-app')

    await call('reindex', { repo: path.join(root, 'tests/fixtures/react-app') })
    expect(JSON.parse(await call('graph_stats')).repo).toContain('react-app')
  })

  it('reindexes with the type checker and reports the mode in stats', async () => {
    expect(JSON.parse(await call('graph_stats')).typeAware).toBe(false)

    const out = await call('reindex', {
      repo: path.join(root, 'tests/fixtures/types-app'),
      types: true,
    })
    expect(out).toContain('reindexed')
    const stats = JSON.parse(await call('graph_stats'))
    expect(stats.typeAware).toBe(true)
    expect(stats.repo).toContain('types-app')

    // a re-export the name-based mode cannot see is present in the reindexed graph
    const info = await call('node_info', { node: 'sym:src/app.ts#run' })
    expect(info).toContain('format')

    await call('reindex', { repo: path.join(root, 'tests/fixtures/react-app'), types: false })
    expect(JSON.parse(await call('graph_stats')).typeAware).toBe(false)
  }, 60_000)

  it('reports a bad reindex target instead of dying', async () => {
    const out = await call('reindex', { repo: path.join(root, 'tests/fixtures/does-not-exist') })
    expect(out).toMatch(/no source files|failed/)
    expect(JSON.parse(await call('graph_stats')).repo).toContain('react-app')
  })
})

describe('hubs and orphans', () => {
  it('ranks the most-connected node first', async () => {
    const first = (await call('hubs', { limit: 3 })).split('\n')[0]
    expect(first).toContain('utils.ts')
  })

  it('lists files nobody imports', async () => {
    const out = await call('orphans')
    expect(out).toContain('src/orphan.ts')
    expect(out).not.toContain('src/lib/utils.ts')
  })
})
