import Graph from 'graphology'
import Sigma from 'sigma'
import FA2Layout from 'graphology-layout-forceatlas2/worker'
import forceAtlas2 from 'graphology-layout-forceatlas2'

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
  meta: { repo: string; files: number; nodes: number; edges: number; generatedAt: string }
  nodes: GNode[]
  edges: GEdge[]
}

const NODE_COLORS: Record<string, string> = {
  Folder: '#4ade80',
  File: '#f97362',
  Function: '#facc15',
  Class: '#f472b6',
  Interface: '#a78bfa',
  Type: '#38bdf8',
  Enum: '#fb923c',
  Variable: '#22d3ee',
}
const EDGE_COLORS: Record<string, string> = {
  contains: '#2b3350',
  defines: '#3b3f66',
  imports: '#7c5cff',
  calls: '#2dd4bf',
  inherits: '#f472b6',
  renders: '#facc15',
}
const fallback = (m: Record<string, string>, k: string) => m[k] ?? '#8891b5'

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T

const hiddenNodeTypes = new Set<string>()
const hiddenEdgeTypes = new Set<string>()
let selected: string | null = null
let neighbors: Set<string> | null = null

const data: GraphFile = await fetch('/graph.json').then((r) => {
  if (!r.ok) throw new Error('graph.json not found — run `pnpm extract <repo>` first')
  return r.json()
})

const graph = new Graph({ type: 'directed', multi: true })

// Seed positions on a circle; FA2 unfolds it from there.
const N = data.nodes.length
data.nodes.forEach((n, i) => {
  const a = (2 * Math.PI * i) / N
  const r = 100 + 400 * Math.sqrt(Math.random())
  graph.addNode(n.id, {
    label: n.label,
    nodeType: n.type,
    file: n.file ?? '',
    x: Math.cos(a) * r,
    y: Math.sin(a) * r,
    size: 1.5,
    color: fallback(NODE_COLORS, n.type),
  })
})
for (const e of data.edges) {
  if (!graph.hasNode(e.source) || !graph.hasNode(e.target)) continue
  graph.addEdge(e.source, e.target, {
    edgeType: e.type,
    size: 0.4,
    color: fallback(EDGE_COLORS, e.type),
  })
}

// Size by degree so hubs read as hubs.
let maxDeg = 1
graph.forEachNode((n) => (maxDeg = Math.max(maxDeg, graph.degree(n))))
graph.forEachNode((n, attr) => {
  const d = graph.degree(n)
  graph.setNodeAttribute(n, 'size', 1.2 + 6 * Math.sqrt(d / maxDeg))
  attr.degree = d
})

$('#meta').textContent = `${data.meta.repo.split('/').pop()} · ${data.meta.files} files`
$('#counts').textContent = `${graph.order.toLocaleString()} nodes / ${graph.size.toLocaleString()} edges`

// ---------- filters ----------
function buildChips(container: HTMLElement, counts: Map<string, number>, colors: Record<string, string>, hidden: Set<string>) {
  container.innerHTML = ''
  for (const [type, n] of [...counts].sort((a, b) => b[1] - a[1])) {
    const el = document.createElement('span')
    el.className = 'chip'
    el.dataset.type = type
    el.innerHTML = `<span class="dot" style="background:${fallback(colors, type)}"></span>${type}<span class="n">${n.toLocaleString()}</span>`
    el.onclick = () => {
      hidden.has(type) ? hidden.delete(type) : hidden.add(type)
      el.classList.toggle('off', hidden.has(type))
      renderer.refresh()
    }
    container.append(el)
  }
}

const nodeCounts = new Map<string, number>()
graph.forEachNode((_, a) => nodeCounts.set(a.nodeType, (nodeCounts.get(a.nodeType) ?? 0) + 1))
const edgeCounts = new Map<string, number>()
graph.forEachEdge((_, a) => edgeCounts.set(a.edgeType, (edgeCounts.get(a.edgeType) ?? 0) + 1))

// ---------- renderer ----------
const renderer = new Sigma(graph, $('#graph'), {
  renderLabels: false,
  renderEdgeLabels: false,
  defaultEdgeType: 'line',
  labelDensity: 0.2,
  labelGridCellSize: 120,
  labelRenderedSizeThreshold: 8,
  labelColor: { color: '#d7dbee' },
  nodeReducer: (node, attr) => {
    const res: Record<string, unknown> = { ...attr }
    if (hiddenNodeTypes.has(attr.nodeType)) res.hidden = true
    if (neighbors) {
      if (node === selected) {
        res.highlighted = true
        res.zIndex = 2
        res.size = attr.size * 1.8
      } else if (neighbors.has(node)) {
        res.zIndex = 1
      } else {
        res.color = '#1b1f30'
        res.label = ''
      }
    }
    return res
  },
  edgeReducer: (edge, attr) => {
    const res: Record<string, unknown> = { ...attr }
    if (hiddenEdgeTypes.has(attr.edgeType)) res.hidden = true
    const s = graph.source(edge)
    const t = graph.target(edge)
    if (hiddenNodeTypes.has(graph.getNodeAttribute(s, 'nodeType')) || hiddenNodeTypes.has(graph.getNodeAttribute(t, 'nodeType'))) {
      res.hidden = true
    }
    if (neighbors && s !== selected && t !== selected) res.hidden = true
    return res
  },
})

buildChips($('#node-filters'), nodeCounts, NODE_COLORS, hiddenNodeTypes)
buildChips($('#edge-filters'), edgeCounts, EDGE_COLORS, hiddenEdgeTypes)

for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-all],[data-none]')) {
  btn.onclick = () => {
    const isNode = (btn.dataset.all ?? btn.dataset.none) === 'node'
    const set = isNode ? hiddenNodeTypes : hiddenEdgeTypes
    const counts = isNode ? nodeCounts : edgeCounts
    set.clear()
    if ('none' in btn.dataset) for (const k of counts.keys()) set.add(k)
    const box = isNode ? $('#node-filters') : $('#edge-filters')
    for (const chip of box.querySelectorAll<HTMLElement>('.chip')) {
      chip.classList.toggle('off', set.has(chip.dataset.type!))
    }
    renderer.refresh()
  }
}

const labelsBox = $<HTMLInputElement>('#show-labels')
labelsBox.onchange = () => {
  renderer.setSetting('renderLabels', labelsBox.checked)
  renderer.refresh()
}

// ---------- layout ----------
const settings = forceAtlas2.inferSettings(graph)
const layout = new FA2Layout(graph, { settings: { ...settings, slowDown: 10 } })
const status = $('#layout-status')

function runLayout(ms = Math.min(20000, 4000 + graph.order)) {
  layout.start()
  status.textContent = 'layout running…'
  window.setTimeout(() => {
    layout.stop()
    status.textContent = 'layout settled'
  }, ms)
}
runLayout()
$('#relayout').onclick = () => runLayout(8000)

// ---------- selection ----------
function select(node: string | null) {
  selected = node
  if (!node) {
    neighbors = null
    $('#detail').innerHTML = ''
    renderer.refresh()
    return
  }
  neighbors = new Set(graph.neighbors(node))
  const a = graph.getNodeAttributes(node)
  const out = graph.outEdges(node).map((e) => ({ e, other: graph.target(e) }))
  const inc = graph.inEdges(node).map((e) => ({ e, other: graph.source(e) }))
  const list = (items: typeof out, dir: string) =>
    items
      .slice(0, 25)
      .map(
        ({ e, other }) =>
          `<li data-node="${other}">${dir} <b>${graph.getEdgeAttribute(e, 'edgeType')}</b> → ${graph.getNodeAttribute(other, 'label')}</li>`,
      )
      .join('')
  $('#detail').innerHTML = `
    <h3>${a.label}</h3>
    <div class="path">${a.nodeType} · ${a.file || ''}</div>
    <div class="path">degree ${a.degree} (out ${out.length} / in ${inc.length})</div>
    <ul>${list(out, '→')}${list(inc, '←')}</ul>`
  for (const li of $('#detail').querySelectorAll<HTMLElement>('li')) {
    li.onclick = () => select(li.dataset.node!)
  }
  renderer.refresh()
}

renderer.on('clickNode', ({ node }) => select(node))
renderer.on('clickStage', () => select(null))
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') select(null)
})

// ---------- search ----------
const search = $<HTMLInputElement>('#search')
const results = $('#results')
search.oninput = () => {
  const q = search.value.trim().toLowerCase()
  results.innerHTML = ''
  if (q.length < 2) return
  const hits: string[] = []
  graph.forEachNode((n, a) => {
    if (hits.length < 40 && String(a.label).toLowerCase().includes(q)) hits.push(n)
  })
  for (const n of hits) {
    const a = graph.getNodeAttributes(n)
    const el = document.createElement('div')
    el.innerHTML = `${a.label} <span class="path">${a.nodeType}</span>`
    el.onclick = () => {
      select(n)
      renderer.getCamera().animate({ x: 0.5, y: 0.5, ratio: 0.15 }, { duration: 400 })
    }
    results.append(el)
  }
}
