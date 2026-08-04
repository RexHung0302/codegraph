/**
 * codegraph extractor — parse a TS/JS repo into a node/edge graph.
 *
 * Usage: pnpm extract <repo-path> [--out web/public/graph.json] [--types]
 *
 * AST-only by default (no type checker) so it stays fast on large repos. Call
 * edges are then resolved by name against declarations in the same file or its
 * imports, which is an approximation: dynamic dispatch and re-exports are missed.
 *
 * `--types` turns the checker on: every identifier is resolved through its
 * symbol first, and the name-based path is kept as the fallback, so the mode is
 * strictly additive. It costs memory — the whole program has to stay in memory
 * instead of one file at a time.
 */
import fs from 'node:fs'
import path from 'node:path'
import { Project, Node, SyntaxKind, ts, type SourceFile } from 'ts-morph'

type NodeType =
  | 'Folder'
  | 'File'
  | 'Function'
  | 'Class'
  | 'Interface'
  | 'Type'
  | 'Enum'
  | 'Variable'

type EdgeType = 'contains' | 'defines' | 'imports' | 'calls' | 'inherits' | 'renders'

interface GNode {
  id: string
  label: string
  type: NodeType
  file?: string
}

interface GEdge {
  source: string
  target: string
  type: EdgeType
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.next',
  '.git',
  'dist',
  'build',
  'out',
  'coverage',
  '.turbo',
  '.vercel',
  '.output',
  'storybook-static',
])

/** Extensions parsed directly by ts-morph. */
const CODE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts']
/** Vue SFCs: only their <script> blocks are parsed. */
const SFC_EXTS = ['.vue']
/** Everything that can be a graph node and an import target. */
const EXTS = [...CODE_EXTS, ...SFC_EXTS]

function parseArgs(argv: string[]) {
  const positional: string[] = []
  let out = 'web/public/graph.json'
  let exclude: string[] = []
  let types = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out = argv[++i]
    else if (argv[i] === '--exclude') exclude = argv[++i].split(',').map((s) => s.trim()).filter(Boolean)
    else if (argv[i] === '--types') types = true
    else positional.push(argv[i])
  }
  if (!positional[0]) {
    console.error('usage: pnpm extract <repo-path> [--out <file>] [--exclude dir1,dir2] [--types]')
    process.exit(1)
  }
  return { repo: path.resolve(positional[0]), out: path.resolve(out), exclude, types }
}

function walk(dir: string, ignored: Set<string>, acc: string[] = []): string[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return acc
  }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (ignored.has(e.name)) continue
      walk(full, ignored, acc)
    } else if (e.isFile()) {
      const ext = path.extname(e.name)
      if (EXTS.includes(ext) && !e.name.endsWith('.d.ts')) acc.push(full)
    }
  }
  return acc
}

interface Alias {
  prefix: string
  targets: string[]
}

/**
 * Collect module aliases from every source a frontend repo might declare them in:
 * the root tsconfig/jsconfig, any `tsconfig.*.json` it references (the Vite
 * "solution style" split), and `resolve.alias` in a vite/vitest config.
 */
function readPathAliases(repo: string): Alias[] {
  const aliases: Alias[] = []
  const seen = new Set<string>()
  const push = (prefix: string, targets: string[]) => {
    const key = `${prefix}|${targets.join(',')}`
    if (!prefix || targets.length === 0 || seen.has(key)) return
    seen.add(key)
    aliases.push({ prefix, targets })
  }

  const visited = new Set<string>()
  const readTsConfig = (cfg: string) => {
    if (visited.has(cfg) || !fs.existsSync(cfg)) return
    visited.add(cfg)
    const read = ts.readConfigFile(cfg, ts.sys.readFile)
    if (read.error || !read.config) return
    const dir = path.dirname(cfg)
    const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dir)
    const co = parsed.options
    const baseUrl = co.baseUrl ?? dir
    for (const [k, v] of Object.entries(co.paths ?? {})) {
      push(
        k.replace(/\*$/, ''),
        (v as string[]).map((t) => path.resolve(baseUrl, t.replace(/\*$/, ''))),
      )
    }
    // solution-style configs keep `paths` in the referenced projects
    for (const ref of read.config.references ?? []) {
      const p = path.resolve(dir, ref.path)
      readTsConfig(fs.existsSync(p) && fs.statSync(p).isDirectory() ? path.join(p, 'tsconfig.json') : p)
    }
  }

  for (const name of ['tsconfig.json', 'jsconfig.json']) readTsConfig(path.join(repo, name))
  for (const name of fs.readdirSync(repo)) {
    if (/^tsconfig\..+\.json$/.test(name)) readTsConfig(path.join(repo, name))
  }

  // Best-effort: some repos declare aliases only in the bundler config.
  for (const name of [
    'vite.config.ts',
    'vite.config.js',
    'vite.config.mts',
    'vitest.config.ts',
    'vue.config.js',
    'vue.config.ts',
    'webpack.config.js',
    'nuxt.config.ts',
  ]) {
    const cfg = path.join(repo, name)
    if (!fs.existsSync(cfg)) continue
    const src = fs.readFileSync(cfg, 'utf8')
    const block = src.match(/alias\s*:\s*\{([\s\S]*?)\n\s*\}/)?.[1]
    if (!block) continue
    // matches: '@': resolve(__dirname, './src')  |  '@': path.join(__dirname, 'src')  |  '@': './src'
    const re = /['"`]([^'"`]+)['"`]\s*:\s*(?:[\w.]*resolve|[\w.]*join)?\(?[^,)]*,?\s*['"`]([^'"`]+)['"`]/g
    for (const m of block.matchAll(re)) {
      push(m[1].replace(/\*$/, ''), [path.resolve(repo, m[2].replace(/\*$/, ''))])
    }
  }

  // Vue CLI / CRA style repos declare no aliases anywhere — `@` is a built-in
  // webpack alias for `src`. Assume it only when nothing else was found.
  if (aliases.length === 0 && fs.existsSync(path.join(repo, 'src'))) {
    push('@/', [path.join(repo, 'src')])
    push('~/', [path.join(repo, 'src')])
  }

  return aliases
}

/**
 * tsconfig-style `paths` for the checker, rebuilt from the aliases the
 * name-based resolver already found — including bundler-only ones the compiler
 * would never see on its own. Without these the checker cannot follow `@/…`
 * imports and every symbol behind one comes back undefined.
 */
function compilerPaths(repo: string, aliases: Alias[]): Record<string, string[]> {
  const paths: Record<string, string[]> = {}
  const rel = (t: string) => path.relative(repo, t).split(path.sep).join('/') || '.'
  for (const a of aliases) {
    // Directory targets are prefix mappings (`@/*` -> `src/*`); a file target is
    // an exact mapping, and keeps whatever extension the alias pointed at.
    const dir = a.targets.some((t) => fs.existsSync(t) && fs.statSync(t).isDirectory())
    const key = dir ? a.prefix.replace(/\/$/, '') + '/*' : a.prefix
    if (!paths[key]) paths[key] = a.targets.map((t) => (dir ? rel(t) + '/*' : rel(t)))
  }
  return paths
}

function resolveModule(
  spec: string,
  fromFile: string,
  fileSet: Set<string>,
  aliases: Array<{ prefix: string; targets: string[] }>,
): string | null {
  const candidates: string[] = []
  if (spec.startsWith('.')) {
    candidates.push(path.resolve(path.dirname(fromFile), spec))
  } else {
    for (const a of aliases) {
      if (spec.startsWith(a.prefix)) {
        const rest = spec.slice(a.prefix.length)
        for (const t of a.targets) candidates.push(path.resolve(t, rest))
      }
    }
  }
  for (const base of candidates) {
    for (const ext of ['', ...EXTS]) {
      const p = base + ext
      if (fileSet.has(p)) return p
    }
    for (const ext of EXTS) {
      const p = path.join(base, 'index' + ext)
      if (fileSet.has(p)) return p
    }
  }
  return null
}

/**
 * Concatenated `<script>` / `<script setup>` content of a Vue SFC, with the
 * virtual extension ts-morph should parse it as. Returns null for template-only
 * or style-only SFCs.
 */
function sfcScript(file: string): { text: string; ext: string } | null {
  const raw = fs.readFileSync(file, 'utf8')
  const blocks = [...raw.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
  if (blocks.length === 0) return null
  const attrs = blocks.map((b) => b[1]).join(' ')
  const ext = /lang\s*=\s*["']tsx["']/.test(attrs)
    ? '.tsx'
    : /lang\s*=\s*["']ts["']/.test(attrs)
      ? '.ts'
      : '.js'
  return { text: blocks.map((b) => b[2]).join('\n'), ext }
}

/** Component tag names used in a Vue `<template>`, normalized to PascalCase. */
function sfcTemplateTags(file: string): string[] {
  const raw = fs.readFileSync(file, 'utf8')
  const tpl = raw.match(/<template[^>]*>([\s\S]*)<\/template>/)?.[1]
  if (!tpl) return []
  const names = new Set<string>()
  for (const m of tpl.matchAll(/<([A-Za-z][\w.-]*)/g)) {
    const tag = m[1]
    if (!tag.includes('-') && tag[0] === tag[0].toLowerCase()) continue // plain html
    names.add(tag)
    names.add(
      tag
        .split('-')
        .map((s) => s[0].toUpperCase() + s.slice(1))
        .join(''),
    )
  }
  return [...names]
}

/** Nearest enclosing named declaration, used as the source of a call edge. */
function enclosingDecl(node: Node): string | null {
  let cur: Node | undefined = node.getParent()
  while (cur) {
    if (Node.isFunctionDeclaration(cur) || Node.isClassDeclaration(cur)) {
      const n = cur.getName()
      if (n) return n
    }
    if (Node.isMethodDeclaration(cur)) {
      const n = cur.getName()
      if (n) return n
    }
    if (Node.isVariableDeclaration(cur)) {
      const n = cur.getName()
      if (n) return n
    }
    cur = cur.getParent()
  }
  return null
}

/**
 * The name under which a declaration was added to the graph, or null if it is
 * not a graph node. Only top-level declarations are: a method named `name` must
 * not be mistaken for a module-level function of the same name.
 */
function topLevelName(decl: Node): string | null {
  const name = (decl as { getName?: () => string | undefined }).getName?.()
  if (!name) return null
  if (Node.isVariableDeclaration(decl)) {
    const stmt = decl.getParent()?.getParent()
    return stmt && Node.isVariableStatement(stmt) && Node.isSourceFile(stmt.getParent()) ? name : null
  }
  return Node.isSourceFile(decl.getParent()) ? name : null
}

/** The callee's name plus the node carrying it, which the checker resolves from. */
function calleeTarget(call: Node): { name: string; node: Node } | null {
  const expr = (call as any).getExpression?.()
  if (!expr) return null
  if (Node.isIdentifier(expr)) return { name: expr.getText(), node: expr }
  if (Node.isPropertyAccessExpression(expr)) return { name: expr.getName(), node: expr.getNameNode() }
  return null
}

export interface Graph {
  meta: {
    repo: string
    files: number
    nodes: number
    edges: number
    generatedAt: string
    /** true when the graph was extracted with the type checker on (`--types`) */
    typeAware?: boolean
  }
  nodes: GNode[]
  edges: GEdge[]
}

/** Parse a repo into a graph. Pure with respect to the filesystem: reads only. */
export function extractGraph(opts: {
  repo: string
  exclude?: string[]
  quiet?: boolean
  types?: boolean
}): Graph {
  const repo = path.resolve(opts.repo)
  const quiet = opts.quiet ?? false
  const types = opts.types ?? false
  const log = (...a: unknown[]) => {
    if (!quiet) console.log(...a)
  }
  // per-call, so repeated invocations in one process do not leak excludes
  const ignored = new Set([...IGNORED_DIRS, ...(opts.exclude ?? [])])

  const files = walk(repo, ignored)
  const sfcTotal = files.filter((f) => SFC_EXTS.includes(path.extname(f))).length
  log(
    `[1/4] found ${files.length} source files under ${repo}` +
      (sfcTotal ? ` (${sfcTotal} Vue SFC)` : ''),
  )

  const fileSet = new Set(files)
  const aliases = readPathAliases(repo)
  if (aliases.length) log(`      path aliases: ${aliases.map((a) => a.prefix).join(', ')}`)

  if (types) log('      type checker on — resolution is symbol-first, memory scales with repo size')

  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    // Dependencies are never pulled in: everything worth an edge is a repo file
    // we add ourselves, and node_modules typings would dwarf the program.
    skipFileDependencyResolution: true,
    compilerOptions: types
      ? { allowJs: true, baseUrl: repo, paths: compilerPaths(repo, aliases), jsx: ts.JsxEmit.Preserve }
      : { allowJs: true },
  })

  const nodes = new Map<string, GNode>()
  const edges: GEdge[] = []
  const edgeKeys = new Set<string>()

  const addNode = (n: GNode) => {
    if (!nodes.has(n.id)) nodes.set(n.id, n)
  }
  const addEdge = (source: string, target: string, type: EdgeType) => {
    if (source === target) return
    const key = `${source}|${target}|${type}`
    if (edgeKeys.has(key)) return
    edgeKeys.add(key)
    edges.push({ source, target, type })
  }

  const rel = (abs: string) => path.relative(repo, abs)
  const fileId = (abs: string) => `file:${rel(abs)}`
  const symId = (abs: string, name: string) => `sym:${rel(abs)}#${name}`

  // Folder tree + file nodes
  for (const f of files) {
    const r = rel(f)
    addNode({ id: fileId(f), label: path.basename(f), type: 'File', file: r })
    const parts = path.dirname(r).split(path.sep).filter((p) => p && p !== '.')
    let acc = ''
    let prev: string | null = null
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part
      const id = `folder:${acc}`
      addNode({ id, label: part, type: 'Folder', file: acc })
      if (prev) addEdge(prev, id, 'contains')
      prev = id
    }
    if (prev) addEdge(prev, fileId(f), 'contains')
  }

  // Pass 1: declarations
  log('[2/4] parsing declarations…')
  /** file -> declared symbol name -> node id */
  const declIndex = new Map<string, Map<string, string>>()
  const sourceFiles = new Map<string, SourceFile>()
  /** ts-morph path -> real path on disk; they differ for the virtual SFC files */
  const realPath = new Map<string, string>()

  let sfcParsed = 0
  for (const f of files) {
    let sf: SourceFile
    try {
      if (SFC_EXTS.includes(path.extname(f))) {
        const script = sfcScript(f)
        if (!script) continue
        sf = project.createSourceFile(f + script.ext, script.text, { overwrite: true })
        sfcParsed++
      } else {
        sf = project.addSourceFileAtPath(f)
      }
    } catch {
      continue
    }
    sourceFiles.set(f, sf)
    realPath.set(sf.getFilePath(), f)
    const local = new Map<string, string>()
    declIndex.set(f, local)

    const declare = (name: string, type: NodeType) => {
      if (!name) return
      const id = symId(f, name)
      addNode({ id, label: name, type, file: rel(f) })
      addEdge(fileId(f), id, 'defines')
      local.set(name, id)
    }

    for (const d of sf.getFunctions()) declare(d.getName() ?? '', 'Function')
    for (const d of sf.getClasses()) declare(d.getName() ?? '', 'Class')
    for (const d of sf.getInterfaces()) declare(d.getName(), 'Interface')
    for (const d of sf.getTypeAliases()) declare(d.getName(), 'Type')
    for (const d of sf.getEnums()) declare(d.getName(), 'Enum')
    for (const stmt of sf.getVariableStatements()) {
      for (const d of stmt.getDeclarations()) {
        const init = d.getInitializer()
        const isFn =
          init != null &&
          (Node.isArrowFunction(init) || Node.isFunctionExpression(init))
        declare(d.getName(), isFn ? 'Function' : 'Variable')
      }
    }
  }

  /**
   * Resolve an identifier to a node id through the type checker. Follows import
   * aliases (so re-export chains land on the real declaration) and property
   * accesses on typed receivers (so `repo.save()` reaches the method's class
   * rather than whatever top-level `save` happens to be in scope).
   *
   * Returns null for anything declared outside the indexed repo — node_modules,
   * lib.d.ts, or an unresolved module — which leaves the name-based path in
   * charge, so turning the checker on never removes an edge.
   */
  const checkerId = (node: Node | undefined): string | null => {
    if (!types || !node) return null
    let sym: ReturnType<Node['getSymbol']>
    try {
      sym = node.getSymbol()
    } catch {
      return null // a malformed file can make the checker throw; fall back
    }
    if (!sym) return null
    sym = sym.getAliasedSymbol() ?? sym
    for (const d of sym.getDeclarations()) {
      // An import binding is the alias, not the declaration; if it survived
      // getAliasedSymbol the target was unresolvable and there is nothing to point at.
      if (Node.isImportSpecifier(d) || Node.isImportClause(d) || Node.isNamespaceImport(d)) continue
      const file = realPath.get(d.getSourceFile().getFilePath())
      if (!file) continue
      const table = declIndex.get(file)
      if (!table) continue
      // Walk out to the nearest enclosing declaration this graph has a node for:
      // a method resolves to its class, an object-literal property to its const.
      let cur: Node | undefined = d
      while (cur && !Node.isSourceFile(cur)) {
        const name = topLevelName(cur)
        if (name && table.has(name)) return table.get(name)!
        cur = cur.getParent()
      }
      return fileId(file)
    }
    return null
  }

  // Pass 2: imports / calls / inheritance
  log('[3/4] resolving imports & calls…')
  for (const [f, sf] of sourceFiles) {
    const local = declIndex.get(f) ?? new Map()
    /** imported name -> node id in the target file */
    const imported = new Map<string, string>()

    for (const imp of sf.getImportDeclarations()) {
      const spec = imp.getModuleSpecifierValue()
      const target = resolveModule(spec, f, fileSet, aliases)
      if (!target) continue
      addEdge(fileId(f), fileId(target), 'imports')
      // An SFC importing another SFC is a component usage regardless of the
      // template language (html, pug, jsx), which the tag scan below cannot see.
      if (SFC_EXTS.includes(path.extname(f)) && SFC_EXTS.includes(path.extname(target))) {
        addEdge(fileId(f), fileId(target), 'renders')
      }
      const targetDecls = declIndex.get(target)
      if (!targetDecls) continue
      for (const named of imp.getNamedImports()) {
        const origin = named.getName()
        const alias = named.getAliasNode()?.getText() ?? origin
        // checker first: `import { x } from './barrel'` where the barrel only
        // re-exports x has no declaration of x to bind to by name.
        const id = checkerId(named.getNameNode()) ?? targetDecls.get(origin)
        if (id) imported.set(alias, id)
      }
      const def = imp.getDefaultImport()?.getText()
      if (def) {
        // A default export often has no named declaration to bind to — a Vue SFC
        // `export default {}` being the common case. Fall back to the file node
        // so component usage still produces an edge.
        imported.set(def, targetDecls.get(def) ?? targetDecls.get('default') ?? fileId(target))
      }
    }

    const resolveName = (name: string) => local.get(name) ?? imported.get(name) ?? null

    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = calleeTarget(call)
      if (!callee) continue
      const targetId = checkerId(callee.node) ?? resolveName(callee.name)
      if (!targetId) continue
      const fromName = enclosingDecl(call)
      const sourceId = fromName ? resolveName(fromName) ?? fileId(f) : fileId(f)
      addEdge(sourceId, targetId, 'calls')
    }

    // component usage: JSX elements (React) and template tags (Vue SFC)
    const renderTarget = (tag: string, node?: Node) => {
      const id = checkerId(node) ?? resolveName(tag) ?? resolveName(tag.split('.')[0])
      if (id) addEdge(fileId(f), id, 'renders')
    }
    for (const kind of [SyntaxKind.JsxOpeningElement, SyntaxKind.JsxSelfClosingElement] as const) {
      for (const el of sf.getDescendantsOfKind(kind)) {
        const tagNode = el.getTagNameNode()
        const tag = tagNode.getText()
        if (/^[A-Z]/.test(tag)) renderTarget(tag, Node.isIdentifier(tagNode) ? tagNode : undefined)
      }
    }
    if (SFC_EXTS.includes(path.extname(f))) {
      // template tags have no AST node in the script block — name-based only
      for (const tag of sfcTemplateTags(f)) renderTarget(tag)
    }

    for (const cls of sf.getClasses()) {
      const selfId = local.get(cls.getName() ?? '')
      if (!selfId) continue
      const base = cls.getExtends()?.getExpression()
      if (base) {
        const id = checkerId(base) ?? resolveName(base.getText())
        if (id) addEdge(selfId, id, 'inherits')
      }
      for (const impl of cls.getImplements()) {
        const expr = impl.getExpression()
        const id = checkerId(expr) ?? resolveName(expr.getText())
        if (id) addEdge(selfId, id, 'inherits')
      }
    }

    // free the AST — keeps memory flat on large repos. Not an option with the
    // checker on: files still to be processed resolve symbols back into this one.
    if (!types) project.removeSourceFile(sf)
  }

  return {
    meta: {
      repo,
      files: files.length,
      nodes: nodes.size,
      edges: edges.length,
      generatedAt: new Date().toISOString(),
      ...(types ? { typeAware: true } : {}),
    },
    nodes: [...nodes.values()],
    edges,
  }
}

/** Count occurrences of a key, used for the CLI summary and by tests. */
export function countBy<T>(items: Iterable<T>, key: (t: T) => string): Record<string, number> {
  const m = new Map<string, number>()
  for (const it of items) m.set(key(it), (m.get(key(it)) ?? 0) + 1)
  return Object.fromEntries([...m].sort((a, b) => b[1] - a[1]))
}

function main() {
  const { repo, out, exclude, types } = parseArgs(process.argv.slice(2))
  const t0 = Date.now()
  const graph = extractGraph({ repo, exclude, types })
  if (graph.meta.files === 0) {
    console.error('no source files — wrong path?')
    process.exit(1)
  }

  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(graph))

  console.log(`[4/4] wrote ${out} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`)
  console.log(
    `      nodes ${graph.meta.nodes} / edges ${graph.meta.edges} in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  )
  console.log('      nodes by type:', countBy(graph.nodes, (n) => n.type))
  console.log('      edges by type:', countBy(graph.edges, (e) => e.type))
}

// Only run the CLI when invoked directly, so tests can import extractGraph().
if (process.argv[1] && /extract\.ts$/.test(process.argv[1])) main()
