import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { countBy, extractGraph, type Graph } from '../src/extract.js'

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

const react = extractGraph({ repo: path.join(fixtures, 'react-app'), quiet: true })
const vue = extractGraph({ repo: path.join(fixtures, 'vue-app'), quiet: true })
const vueNoGenerated = extractGraph({
  repo: path.join(fixtures, 'vue-app'),
  exclude: ['generated'],
  quiet: true,
})

const ids = (g: Graph) => new Set(g.nodes.map((n) => n.id))
const has = (g: Graph, source: string, type: string, target: string) =>
  g.edges.some((e) => e.source === source && e.type === type && e.target === target)
const typeOf = (g: Graph, id: string) => g.nodes.find((n) => n.id === id)?.type

describe('node extraction', () => {
  it('creates a node per source file', () => {
    expect(ids(react)).toContain('file:src/lib/utils.ts')
    expect(ids(react)).toContain('file:src/components/Button.tsx')
  })

  it('builds the folder chain', () => {
    expect(ids(react)).toContain('folder:src')
    expect(ids(react)).toContain('folder:src/lib')
    expect(has(react, 'folder:src', 'contains', 'folder:src/lib')).toBe(true)
    expect(has(react, 'folder:src/lib', 'contains', 'file:src/lib/utils.ts')).toBe(true)
  })

  it('classifies declarations by kind', () => {
    expect(typeOf(react, 'sym:src/lib/utils.ts#cn')).toBe('Function')
    expect(typeOf(react, 'sym:src/lib/utils.ts#VERSION')).toBe('Variable')
    expect(typeOf(react, 'sym:src/lib/utils.ts#Theme')).toBe('Type')
    expect(typeOf(react, 'sym:src/lib/utils.ts#User')).toBe('Interface')
    expect(typeOf(react, 'sym:src/lib/utils.ts#Status')).toBe('Enum')
    expect(typeOf(react, 'sym:src/components/Panel.tsx#Panel')).toBe('Class')
  })

  it('types an arrow-function const as Function, not Variable', () => {
    expect(typeOf(react, 'sym:src/components/Panel.tsx#Card')).toBe('Function')
  })

  it('links a file to what it declares', () => {
    expect(has(react, 'file:src/lib/utils.ts', 'defines', 'sym:src/lib/utils.ts#cn')).toBe(true)
  })

  it('skips excluded directories', () => {
    expect(ids(vue)).toContain('file:src/generated/api-types.ts')
    expect(ids(vueNoGenerated)).not.toContain('file:src/generated/api-types.ts')
    expect(vueNoGenerated.nodes.filter((n) => n.type === 'Type')).toHaveLength(0)
  })
})

describe('alias resolution', () => {
  it('resolves tsconfig paths aliases', () => {
    expect(has(react, 'file:src/components/Button.tsx', 'imports', 'file:src/lib/utils.ts')).toBe(true)
  })

  it('resolves relative imports', () => {
    expect(has(react, 'file:src/components/Panel.tsx', 'imports', 'file:src/components/Button.tsx')).toBe(true)
  })

  it('falls back to @/ -> src when a repo declares no aliases', () => {
    // vue-app has no tsconfig at all, like a Vue CLI project
    expect(has(vue, 'file:src/components/PugParent.vue', 'imports', 'file:src/components/Child.vue')).toBe(true)
    expect(has(vue, 'file:src/components/PugParent.vue', 'imports', 'file:src/helpers.js')).toBe(true)
  })
})

describe('call and inheritance edges', () => {
  it('links a caller to an imported callee', () => {
    expect(has(react, 'sym:src/components/Button.tsx#Button', 'calls', 'sym:src/lib/utils.ts#cn')).toBe(true)
  })

  it('attributes a call to its enclosing declaration', () => {
    expect(has(react, 'sym:src/components/Panel.tsx#Card', 'calls', 'sym:src/lib/utils.ts#cn')).toBe(true)
  })

  it('records class inheritance', () => {
    expect(has(react, 'sym:src/components/Panel.tsx#Panel', 'inherits', 'sym:src/components/Panel.tsx#Base')).toBe(true)
  })

  it('resolves calls inside a Vue SFC script block', () => {
    // Options-API methods are object-literal properties, not top-level
    // declarations, so the call is attributed to the file — the documented
    // fallback, not a missing edge.
    expect(has(vue, 'file:src/components/PugParent.vue', 'calls', 'sym:src/helpers.js#formatName')).toBe(true)
    expect(vue.nodes.some((n) => n.id === 'sym:src/components/PugParent.vue#title')).toBe(false)
  })
})

describe('renders edges', () => {
  it('records JSX component usage', () => {
    expect(has(react, 'file:src/components/Panel.tsx', 'renders', 'sym:src/components/Button.tsx#Button')).toBe(true)
  })

  it('records SFC component usage even with a pug template', () => {
    expect(has(vue, 'file:src/components/PugParent.vue', 'renders', 'file:src/components/Child.vue')).toBe(true)
  })

  it('does not emit renders for plain html tags', () => {
    const bogus = react.edges.filter((e) => e.type === 'renders' && e.target.includes('#div'))
    expect(bogus).toHaveLength(0)
  })
})

describe('graph invariants', () => {
  for (const [name, g] of Object.entries({ react, vue })) {
    it(`${name}: every edge endpoint exists`, () => {
      const known = ids(g)
      const dangling = g.edges.filter((e) => !known.has(e.source) || !known.has(e.target))
      expect(dangling).toEqual([])
    })

    it(`${name}: no self edges`, () => {
      expect(g.edges.filter((e) => e.source === e.target)).toEqual([])
    })

    it(`${name}: edges are deduplicated`, () => {
      const keys = g.edges.map((e) => `${e.source}|${e.target}|${e.type}`)
      expect(new Set(keys).size).toBe(keys.length)
    })

    it(`${name}: meta matches the payload`, () => {
      expect(g.meta.nodes).toBe(g.nodes.length)
      expect(g.meta.edges).toBe(g.edges.length)
      expect(g.meta.files).toBe(g.nodes.filter((n) => n.type === 'File').length)
    })
  }

  it('is deterministic across runs', () => {
    const again = extractGraph({ repo: path.join(fixtures, 'react-app'), quiet: true })
    expect(again.nodes).toEqual(react.nodes)
    expect(again.edges).toEqual(react.edges)
  })

  it('does not leak --exclude between calls', () => {
    // vue was extracted before vueNoGenerated; re-running must see generated/ again
    const rerun = extractGraph({ repo: path.join(fixtures, 'vue-app'), quiet: true })
    expect(ids(rerun)).toContain('file:src/generated/api-types.ts')
  })
})

describe('type-aware extraction (--types)', () => {
  const repo = path.join(fixtures, 'types-app')
  const named = extractGraph({ repo, quiet: true })
  const typed = extractGraph({ repo, quiet: true, types: true })

  it('records the mode in meta', () => {
    expect(named.meta.typeAware).toBeUndefined()
    expect(typed.meta.typeAware).toBe(true)
  })

  it('follows a re-export to the real declaration', () => {
    // src/lib/index.ts only re-exports format; there is no `format` to bind to by name
    expect(has(named, 'sym:src/app.ts#run', 'calls', 'sym:src/lib/format.ts#format')).toBe(false)
    expect(has(typed, 'sym:src/app.ts#run', 'calls', 'sym:src/lib/format.ts#format')).toBe(true)
  })

  it('resolves a method call on a typed receiver instead of the same-named function', () => {
    // app.ts imports `name` and also calls the method `repo.name()`
    expect(has(named, 'sym:src/app.ts#run', 'calls', 'sym:src/repo.ts#name')).toBe(true) // wrong edge
    expect(has(typed, 'sym:src/app.ts#run', 'calls', 'sym:src/repo.ts#name')).toBe(false)
    expect(has(typed, 'sym:src/app.ts#run', 'calls', 'sym:src/repo.ts#Repo')).toBe(true)
    // the genuine call to the imported function is untouched
    expect(has(typed, 'sym:src/app.ts#moduleName', 'calls', 'sym:src/repo.ts#name')).toBe(true)
  })

  it('keeps the same nodes and import edges as the name-based run', () => {
    expect(ids(typed)).toEqual(ids(named))
    const imports = (g: Graph) =>
      g.edges.filter((e) => e.type === 'imports').map((e) => `${e.source}->${e.target}`).sort()
    expect(imports(typed)).toEqual(imports(named))
  })

  it('still resolves aliases, JSX and SFCs when the checker finds nothing', () => {
    // the checker cannot resolve `.vue` modules; the name-based path must still fire
    const typedVue = extractGraph({ repo: path.join(fixtures, 'vue-app'), quiet: true, types: true })
    expect(has(typedVue, 'file:src/components/PugParent.vue', 'renders', 'file:src/components/Child.vue')).toBe(true)
    expect(has(typedVue, 'file:src/components/PugParent.vue', 'calls', 'sym:src/helpers.js#formatName')).toBe(true)

    const typedReact = extractGraph({ repo: path.join(fixtures, 'react-app'), quiet: true, types: true })
    expect(has(typedReact, 'sym:src/components/Button.tsx#Button', 'calls', 'sym:src/lib/utils.ts#cn')).toBe(true)
    expect(has(typedReact, 'file:src/components/Panel.tsx', 'renders', 'sym:src/components/Button.tsx#Button')).toBe(true)
    expect(has(typedReact, 'sym:src/components/Panel.tsx#Panel', 'inherits', 'sym:src/components/Panel.tsx#Base')).toBe(true)
  })

  it('emits no dangling or self edges', () => {
    const known = ids(typed)
    expect(typed.edges.filter((e) => !known.has(e.source) || !known.has(e.target))).toEqual([])
    expect(typed.edges.filter((e) => e.source === e.target)).toEqual([])
  })
})

describe('countBy', () => {
  it('counts and sorts descending', () => {
    expect(countBy(['a', 'b', 'a'], (s) => s)).toEqual({ a: 2, b: 1 })
  })
})
