# codegraph 🕸 — 把你的 codebase 變成一張圖，給你看，也給你的 agent 查

<p align="center">
  <img src="docs/screenshot.png" alt="codegraph 檢視器：400 檔的 Next.js 專案，1,854 節點 / 4,625 邊">
</p>

<p align="center">
  <a href="https://github.com/RexHung0302/codegraph/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/RexHung0302/codegraph/ci.yml?branch=main&style=flat-square&label=ci" alt="CI status"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen?style=flat-square" alt="Node >= 20"></a>
  <a href="https://modelcontextprotocol.io"><img src="https://img.shields.io/badge/MCP-server-7c5cff?style=flat-square" alt="MCP server"></a>
  <img src="https://img.shields.io/github/languages/top/RexHung0302/codegraph?style=flat-square" alt="Top language">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="License: MIT"></a>
  <a href="#開發"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square" alt="PRs welcome"></a>
</p>

codegraph 把 TypeScript / JavaScript / Vue 專案解析成一張圖——節點是檔案與 symbol，邊是 import、呼叫、元件使用、繼承。WebGL 檢視器讓結構看得見；MCP server 讓 coding agent 用查詢取代 grep。

[快速開始](#快速開始)．[Type-aware 模式](#type-aware-模式)．[Monorepo](#monorepo)．[MCP 工具](docs/mcp-tools.md)．[使用情境](docs/recipes.zh-TW.md)．[實測數據](docs/benchmarks.zh-TW.md)．[圖 schema](docs/graph-schema.md)．[English](README.md)

## 為什麼做這個

`grep` 只能回答「這個字串出現在哪」，回答不了「改這個會炸到誰」「哪些檔案是動了會出事的樞紐」「這個 codebase 長什麼樣」。codegraph 把結構抽出來一次，之後你和你的 agent 都直接查它。

在一個 400 檔的專案上，問「哪些檔案重要」用 `hubs` 花 369 bytes，自己讀檔要 29.7 KB——同樣的答案，約 80 倍的 context 差距。[完整數字](docs/benchmarks.zh-TW.md)。

## 安裝

Node >= 20 與 pnpm（npm、yarn 也可以）。尚未發佈到 npm，請 clone 下來跑。

```bash
git clone https://github.com/RexHung0302/codegraph.git
cd codegraph
pnpm install
```

## 快速開始

```bash
# 1. 建立索引
pnpm extract /path/to/your/repo

# 2. 開圖來看
pnpm dev            # http://localhost:5173

# 3. 或讓 agent 去查
pnpm mcp
```

```
pnpm extract <repo-path> [--out <file>] [--exclude dir1,dir2] [--types]
```

| 參數 | 預設 | 意義 |
|---|---|---|
| `--out` | `web/public/graph.json` | 圖檔輸出位置 |
| `--exclude` | – | 額外要跳過的目錄名，逗號分隔 |
| `--types` | 關閉 | 改用 TypeScript type checker 解析，而不是用名字——見 [type-aware 模式](#type-aware-模式) |

一律跳過：`node_modules`、`.git`、`.next`、`dist`、`build`、`out`、`coverage`、`.turbo`、`.vercel`、`.output`、`storybook-static`，以及所有 `.d.ts`。

> 記得排除產生出來的程式碼。把 Prisma client 一起索引會多出好幾千個 `Type` 節點淹掉整張圖，`--exclude generated` 通常是第一步。

## 三個部分怎麼組起來

三塊互相獨立，中間只靠一個 JSON 檔溝通。

- **`src/extract.ts`** 用 [ts-morph](https://ts-morph.com) 走 AST 產生 `graph.json`。唯一知道原始碼語言的地方。
- **`web/`** 用 [sigma.js](https://www.sigmajs.org) 與 graphology 繪圖，ForceAtlas2 跑在 worker。
- **`src/mcp.ts`** 用 [MCP](https://modelcontextprotocol.io) 提供同一份檔案——七個工具，圖檔變動時自動熱重載。

| Node | 來源 | | Edge | 意義 |
|---|---|---|---|---|
| `Folder` / `File` | 目錄樹 | | `contains` | folder → folder / file |
| `Function` | function 宣告與箭頭函式綁定 | | `defines` | file → 它宣告的 symbol |
| `Class` / `Interface` / `Type` / `Enum` | 對應宣告 | | `imports` | file → file |
| `Variable` | 其餘 top-level 綁定 | | `calls` | 呼叫者 → 被呼叫者 |
| | | | `renders` | file → 它使用的元件 |
| | | | `inherits` | class `extends` / `implements` |

## Type-aware 模式

預設每條邊都是**用名字**解析：快，但邊角一定錯——re-export 沒有可綁定的宣告，`repo.name()` 也分不出跟 import 進來的 `name` 函式有什麼不同。

`pnpm extract <repo> --types` 用同一套走訪流程，但打開 TypeScript type checker：每個 identifier 先走 symbol 解析，名字解析保留為 fallback，所以這個模式**只會加邊，不會少掉預設模式找得到的邊**。

| | 名字解析（預設） | `--types` |
|---|---|---|
| re-export（`export { x } from './x'`） | 追不到 | 追到真正的宣告 |
| 有型別 receiver 上的 method 呼叫 | 連到 scope 內任何同名 symbol，或整條漏掉 | 連到該 method 所屬的 class |
| 同名衝突 | 可能連錯 | 由 checker 判定 |
| Vue SFC template、`.vue` import | 名字解析 | 不變——checker 解不了 `.vue` 模組 |
| 實測成本（400 檔 Next.js 專案） | 1.3 秒、246 MB | 5.2 秒、706 MB |
| 實測收穫（同一專案） | – | +168 條邊（`calls` +140、`renders` +28），沒有任何邊消失 |

真正的成本是記憶體：預設模式邊走邊釋放每個檔案的 AST，開 checker 就不能釋放，因為後面解析的檔案還會反過來查它的 symbol。repo 大到有感時，用 `--types` 跑一次當基準圖，日常快速重跑仍用預設模式。

`graph.json` 的 `meta.typeAware` 記錄這份圖是哪個模式產生的；`graph_stats` 會回報，`reindex` 預設沿用，除非你傳 `types`。

## Monorepo

**把 extractor 指向單一 package，不要指向 workspace 根目錄。** 只有 repo 根目錄的設定檔會被讀到——`tsconfig.json`、`jsconfig.json`、它 references 到的 project config，以及旁邊的 bundler config——所以從 pnpm/turbo workspace 根目錄跑，各 package 自己的 `paths` alias 全都看不見，imports 會掉到趨近於零。

```bash
pnpm extract apps/web        --out graphs/web.json
pnpm extract packages/ui     --out graphs/ui.json
pnpm mcp graphs/web.json     # 一張圖配一個 MCP server
```

相信輸出之前要知道的三件事：

- **跨 package 的邊不存在。** `import { Button } from '@acme/ui'` 會解析到 `node_modules` 的 symlink，而那永遠不會被索引——所以某個 package 的圖看起來會像「外面沒有人依賴它」。影響面分析只在單一 package 內成立。
- **package 自己的 alias 有效**，前提是它的 `tsconfig.json` 就放在你抽取的那個路徑，這也是一般的專案結構。
- **抽 workspace 根目錄「跑得起來」**，圖也產得出來、檔案與資料夾都在，但 `imports`、`calls`、`renders` 會崩掉。實測某個 pnpm workspace：根目錄 1,610 個檔案只有 646 條 `imports`；其中最大的那個 app 單獨抽是 601 個檔案、**1,253** 條 `imports`。在 monorepo 上看到邊比檔案還少，就是這個限制，不是程式碼本來就鬆散。

Workspace 全域抽取（讀每個 package 的設定，並把 `@scope/pkg` 這種 specifier 連到宣告它的 package）在規劃中，尚未實作。

## MCP server

```bash
claude mcp add codegraph -- pnpm --dir /path/to/codegraph mcp /path/to/graph.json
```

| 工具 | 回答什麼 |
|---|---|
| `graph_stats` | 現在載入哪個 repo、各型別數量 |
| `search_nodes` | 名稱 → node id |
| `node_info` | 某節點的直接鄰居 |
| `impact` | 遞移的 dependents / dependencies |
| `hubs` | 連結最多、最不能亂動的節點 |
| `orphans` | 沒人 import 的檔案（死碼候選） |
| `reindex` | 重新解析並就地重載，不必重啟 |

圖檔在磁碟上變動時 server 會自動重載，所以在另一個終端機跑 `pnpm extract`，下一次工具呼叫就吃得到，永遠不需要重啟。

## 文件

| 你想做什麼 | 從這裡開始 |
|---|---|
| 日常怎麼用 | [使用情境](docs/recipes.zh-TW.md)——七個具體流程 |
| 判斷值不值得導入 | [實測數據與成本](docs/benchmarks.zh-TW.md)——實測的 context 節省 |
| 從 agent 驅動它 | [MCP 工具](docs/mcp-tools.md)——參數與範例輸出 |
| 基於這張圖做東西 | [圖 schema](docs/graph-schema.md)——node id、edge 語意、保證範圍 |
| 參與開發 | [CLAUDE.md](CLAUDE.md)——結構、慣例、如何驗證改動 |

## 限制

相信任何一條邊之前，先讀這段。

- **預設不跑 type checker。** call edge 預設是**用名字**解析：先找同檔宣告，再找該檔 import 進來的名字。動態呼叫、re-export、在有型別的 receiver 上呼叫 method 都追不到；同名 symbol 有機會連錯。[`--types`](#type-aware-模式) 可以修掉後三者，動態呼叫仍然追不到。
- **不解析 Vue template。** SFC 的 `renders` 邊來自「一個 SFC import 另一個 SFC」，所以 html、pug、jsx 樣板都適用；但全域註冊的元件看不見。
- **不支援 monorepo。** 只讀 repo 根目錄的設定檔，且跨 package 的 import 會解析進從不索引的 `node_modules`。請一次抽一個 package——[細節](#monorepo)。
- **沒有增量更新。** 每次都是全量重解析。
- **只支援 TS / JS / Vue。** Svelte、Python、Go 等沒有支援。
- **檢視器一次載入整份 JSON。** 幾萬節點畫得出來，但 ForceAtlas2 要跑一陣子，而且沒有 clustering 的話結果就是一團毛球。

## 開發

```bash
pnpm test            # vitest：52 個測試，跑在 React、Vue 與 type checker fixture 上
pnpm exec tsc --noEmit
pnpm build           # 檢視器的 production build
```

測試會對 `tests/fixtures/` 裡的微型專案跑抽取，並用真實 stdio transport 驅動 MCP server。CI 在 Node 20 與 22 上各跑一次。改抽取邏輯時請**加 fixture case，不要改斷言去迎合新輸出**。

後續規劃：增量抽取、檢視器 clustering、支援 Svelte 與 Astro、monorepo 的 workspace 全域抽取。

## 授權

MIT，見 [LICENSE](LICENSE)。
