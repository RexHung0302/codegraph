# 日常使用情境

實際用得上的場景，大致依效益排序。

### 1. 動手前先估規模

被指派改一個共用 util。這是 10 分鐘的事，還是兩天的事？

```bash
pnpm extract .
pnpm mcp &   # 交給 agent 問，或自己看數字
```

在一個 400 檔的專案上，對 `lib/utils.ts` 跑 `impact` depth 2 回報 **191 個 dependents**。這就是「順手改」跟「要先規劃」的分界，而且你在寫任何程式碼之前就知道了。

### 2. 接手不熟的專案

新工作、新客戶、接手的爛攤子。跑抽取、開檢視器、然後叫 `hubs`。degree 前十名的檔案就是最該先讀的——codebase 真正的決策都住在那裡。檢視器上的 folder 群集會顯示出沒人寫進文件的模組邊界。

### 3. 給你的 coding agent 一張地圖

掛成 MCP server 之後，agent 不用再 grep，改成直接問。「誰呼叫 `getCurrentUser`？」從三次 grep 加一次猜測，變成一次 `node_info`。專案大到塞不進 context window 時，差別最明顯。

```bash
claude mcp add codegraph -- pnpm --dir /path/to/codegraph mcp /path/to/graph.json
```

### 4. 清理前先找死碼

`orphans` 列出沒有任何 `imports`/`renders` 指進來的檔案。濾掉框架進入點（route 檔、設定檔、測試）之後，剩下的就是真正的刪除候選——但動態 import 看不見，每一個都要自己確認過再刪。

### 5. 確認 design system 元件到底有沒有人用

`renders` 邊會統計 JSX 與 Vue SFC 的元件使用。想廢掉 `<Button>` 之前，`node_info` 告訴你有幾個檔案在 render 它。想新增一個「可複用」元件之前，`hubs --type File` 告訴你前三個到底有沒有被複用過。

### 6. 用眼睛審查依賴變動

重構前後各抽一次，然後 diff 兩份 `graph.json`。沒改動的程式碼 node id 是穩定的，所以 diff 出來的就是純結構變化——新增的 import、消失的 call、某個模組悄悄多了十五個 dependents。

```bash
pnpm extract . --out /tmp/before.json
git switch my-refactor && pnpm extract . --out /tmp/after.json
diff <(jq -S .edges /tmp/before.json) <(jq -S .edges /tmp/after.json)
```

### 7. 察覺架構正在腐化

每月跑一次，盯著 hub 清單。當某個 `utils.ts` 的連結數從 30 爬到 95，它已經不是 utility，而是一個藏起來的 god module。圖能讓這件事比 code review 早很多被看見。

---

回到 [README](../README.zh-TW.md)．成本對照見 [benchmarks.zh-TW.md](benchmarks.zh-TW.md)。
