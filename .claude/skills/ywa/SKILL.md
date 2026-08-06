---
name: ywa
description: yw-agent (Ywa) の単一入口。調査・テスト・レビュー・局所修正を Ywa の短命サブエージェント (researcher / tester / reviewer / fixer) に委譲し、返ってきた構造化 JSON (WorkerResult) を検証してから次の判断をする。Ywa 自体を dogfooding しながら改善する作業もここで扱う。ユーザーが「ywa」「ywa に投げて」「サブエージェントで調べて/テストして/レビューして/直して」「worker を回して」「ywa を dogfooding」などと言ったときに使う。
argument-hint: "<research|test|review|fix|タスク内容> [--backend pi|codex]"
---

# ywa — Ywa 入口

あなた（リード agent）が親。Ywa は使い捨ての worker。**スコープ決め・監視・結果の検証・フォールバック・最終報告はすべてあなたが持つ。** Ywa は backend (`pi` / `codex`) を subprocess 起動し、常に1行の `WorkerResult` JSON を返す。

目的は2つ同時:
1. 小さな仕事を委譲して開発を進める。
2. 返ってきた結果の質から Ywa 自身の改善点を見つける（dogfooding）。

## ルーティング（ロール選択）

| 依頼 | role | 権限 |
|---|---|---|
| コードベース調査・箇所特定 | researcher | read 系のみ（編集禁止） |
| diff / 対象のリスク指摘 | reviewer | read 系のみ（編集禁止） |
| テスト/型/lint 実行と失敗診断 | tester | + bash |
| 最小の局所修正＋検証 | fixer | + edit, write, bash |

迷ったら read-only の researcher / reviewer から始める。大きな仕事は**短命1単位**に割ってから渡す。

## スコープの渡し方（努力目標）

worker は必要だと判断すれば自分で読みに行く。親が過度に範囲を縛る必要はないが、**渡す情報が具体的なほど worker は速く正確に動く**。

委譲前に親がやると効果的なこと:

1. **diff を親が取って貼る。** reviewer は bash を持たないので、`git diff` / `git diff --cached` の出力は親が task に埋め込む。
2. **対象の見当をつけて渡す。** `rg <keyword>` で hit を出し、「対象は `path:Lstart-Lend` 周辺」のように伝えると worker の探索が減る。ただし「全文禁止」等の厳しい制限は不要 — worker は role prompt の範囲内で自律判断する。
3. **fixer には `allowed_paths` を渡す**（編集範囲の限定は安全のため有効）。

委譲後:

- `WorkerResult.usage.total_tokens` は確認する。**トークンが多いこと自体は問題ではない** — 回答の品質が低い、または timeout した場合に限り、次回のスコープを具体化する材料にする。
- `ywa stats` でトレンドを見るのは有用だが、閾値で機械的に「多い/少ない」を判定しない。

## 起動

インストール済みまたは `npm link` 済みなら `ywa` を直接使う。

```powershell
ywa run <role> --task .ai/ywa/tasks/<name>.json --pretty
ywa run <role> "タスク内容" --cwd <path> --pretty
```

`npx ywa` は local bin が無い cwd だと npm registry の `ywa` package 解決に行くため使わない。未 link の開発 checkout では repo root から `npm run ywa -- run <role> ...`、または `.env.local` と pi source backend も読む `./ywa-test.ps1 run <role> ...` / `./ywa-test.sh run <role> ...` を使う。

ソースから直接: `node_modules/.bin/tsx packages/ywa/src/cli.ts run <role> "..."`。

### 進捗ログ（既定 ON）

実行中、worker の動きが stderr に1行ずつ流れる（stdout は JSON 専用なので `| jq` 等はそのまま使える）。

```
ywa 1s   * start
ywa 4s   > grep "resolveDbPath"
ywa 7s   > read src/profile/db.ts
ywa 39s  . working          # 無音区間（thinking 等）は10秒ごとにハートビート
ywa 53s  * done
```

マーカー: `*` フェーズ / `>` tool 呼び出し / `!` エラー・timeout event / `~` compaction / `.` ハートビート。**timeout しても最後の行で「何をしていたか」が残る**ので、無音タイムアウトの原因がすぐ分かる。抑制は `--quiet`。

### backend とモデル

- `--backend pi`（既定）— OpenRouter 等を従量で利用。Windows でも安定。各ロールの policy 既定は `openrouter` / `deepseek/deepseek-v4-flash`。`run <role>` だけで動く。
- `--backend codex` — `codex exec` 経由で **Codex/ChatGPT サブスク枠**の `gpt-5.3-codex-spark` を利用（要 `codex login`）。コスパ重視。
  - codex は policy の OpenRouter モデル id（`/` 入り）を無視し、既定 `gpt-5.3-codex-spark` を使う（`YWA_CODEX_MODEL` / slash 無し `--model` で上書き）。
  - **Windows 注意**: codex の sandbox が壊れているため既定で bypass（unsandboxed）になる。role プロンプト＋git-diff 検証は効くが OS の sandbox 保証は無い。`YWA_CODEX_SANDBOX` で変更可。
- 別モデルを試すときだけ `--model <id>`（pi は `--provider <name>` も）。

## タスクファイル

`.ai/ywa/tasks/<name>.json`（使い捨てなら `--task` 省略で末尾のタスク文でも可）。

```json
{
  "role": "fixer",
  "task": "src/auth/session.ts の型エラーだけ直す",
  "cwd": ".",
  "test_command": "pnpm test auth",
  "allowed_paths": ["src/auth/**"],
  "timeouts": { "idle_ms": 60000, "hard_ms": 600000 }
}
```

reviewer は diff を親が貼る（bash を持たないため）:

```json
{
  "role": "reviewer",
  "task": "以下の未コミット diff をレビューする。\n\n--- git diff ---\n<ここに git diff / git diff --cached の本文を貼る>",
  "cwd": "."
}
```

## 結果の扱い（status で分岐）

- `ok` — 観測上は成功。`changed_files` を git で確認し、必要なら tests を再実行して受け入れる。
- `no_change` — 何も変わっていない。fixer なら期待と違う → タスクを具体化して再委譲、または自分で実装。
- `failed` — `failure_reason` を見る（`test_failed` / `provider_error` / `missing_final_result` / `schema_validation_error` / `context_overflow`）。
- `timeout` — 2種類ある。どちらも即 Codex 巻き取りではなく、まず委譲継続を試す:
  - `idle_timeout`: 親 runner 側の無音監視 watchdog。worker が「そろそろ諦める」ための制限時間ではない。worker が黙った（イベントが途絶えた）場合の観測結果なので、スコープが広すぎるか、プロンプト改善が必要。
  - `hard_timeout`: worker は活発に動いていたが時間切れ。タスクを分割するか、`timeouts.hard_ms` を伸ばす。
- timeout 時はログ末尾を見て、対象ファイル/行・期待 artifact・残作業を具体化した continuation task を 1 回以上投げ直す。backend/model 切替（例: `pi` -> `codex`）も候補に入れる。
- `blocked` — `permission_blocked`。ロール/権限不足。ロール選択を見直す。

exit code は ok/no_change で 0、それ以外で 1。

## 委譲後の検証（必須）

WorkerResult の `summary` を鵜呑みにしない。

```powershell
git status --short
git diff --stat
```

- `changed_files` と実差分が一致するか。
- researcher/reviewer なのに差分が出ていないか（出ていたら契約違反＝バグ）。
- fixer なら `allowed_paths` を逸脱していないか。
- tester の `tests.passed` を自分でも再実行して確認。

宣言と実態がズレたら、それは Ywa のバグ（観測 / 分類 / プロンプトのどれか）。

## 使用量とプロファイル（SQLite 自動記録）

- 各 `WorkerResult` には `usage` が付く（`input/output/cached/reasoning/total_tokens` と、従量 backend では `cost_usd`。codex などサブスク backend は `cost_usd: null`）。受け入れ判断やコスト報告に使う。
- **すべての run は自動で SQLite に追記される**（依存追加なしの `node:sqlite`）。既定 `.ai/ywa/ywa.db`（`.ai/` ignore 前提）。1 run = 1 行で backend / 実効モデル / role / status / duration / トークン / cost / 変更・コマンド件数 / 完全な result JSON を保存。
  - 制御: `--db <file>` / `YWA_DB`（パス変更）、`--no-db`（その run を記録しない）。
- **集計**: `ywa stats` で `(backend, model, role)` ごとに 実行数・成功率・平均レイテンシ/トークン/コストを表示。`--json` で機械可読。

```powershell
ywa stats              # 集計表
ywa stats --json       # JSON
```

- codex 行は要求した OpenRouter id ではなく**実際に使った codex モデル**（例 `gpt-5.3-codex-spark`）で記録される（backend の `effectiveModel`）。`avg_cost`/`sum_cost` はサブスク backend では `-`。
- backend/モデルの**速度・トークン・コストを比較**したいときは、同一タスクを `--backend pi` と `--backend codex` で回してから `stats` を見る。能力（正答率）の比較には、採点可能な難しめのタスクを複数回回す必要がある点に注意（自明なタスクでは差が出ない）。

## dogfooding フィードバック（改善ループ）

委譲のたびに「契約が崩れた点」を拾い、該当箇所を直す。

- summary が空/的外れ・JSON ブロックが出ない → `packages/ywa/src/roles/<role>.md`（codex 固有の挙動なら `packages/ywa/src/backends/codex.ts` の prompt 構築）
- status / failure_reason の誤分類 → `packages/ywa/src/runner/failure-classifier.ts`
- changed_files / commands_run が実態とズレる → `packages/ywa/src/runner/observer.ts` または `diff.ts`、`run.ts`
- tests.ran/passed の推定がおかしい → `packages/ywa/src/runner/result-builder.ts`
- idle/timeout が頻発する、または既定モデルを変える → `packages/ywa/src/policies/<role>.json`
- backend 起動・イベント変換の不具合 → `packages/ywa/src/backends/{pi,codex,spawn-util}.ts`
- usage が出ない/誤る・stats の集計や記録列がおかしい → `packages/ywa/src/runner/observer.ts`（usage 蓄積）/ `packages/ywa/src/profile/{db,format,types}.ts`

直したら該当ユニットテストを更新し、`packages/ywa` で `node ../../node_modules/vitest/dist/cli.js --run` を通す。コード変更後はルートで `npm run check`。

## 安全

- researcher / reviewer は読み取り専用。編集が起きたらバグ報告。
- fixer が**このリポジトリ自身**を編集する場合は worktree か `allowed_paths` 限定で（同一 cwd の並行セッションを踏むため。AGENTS.md 参照）。
- commit / push は Ywa にさせない。

## フォールバック

Ywa が `provider_error` / `timeout` / `missing_final_result` を出しても即座に引き取らない。まずログ（`.ai/ywa/logs/...`）を保全し、最後の進捗から task を狭める、`timeouts.hard_ms` を伸ばす、backend/model を切り替える、role を見直す、のいずれかで再委譲する。

同じ失敗が続き、再委譲しても新しい観測が増えない、権限/認証/ quota など hard blocker がある、または出力が使い物にならないときだけ、同じタスクをあなたが直接引き取り、「Ywa が（理由）で再委譲後も進まないので引き取った」と報告する。

## 成果報告

- 委譲した role / backend / モデルと、返ってきた `status` / `failure_reason`。
- `usage`（total_tokens と、従量なら cost_usd）。複数回したら `ywa stats` の集計を添える。
- 検証結果（git diff・再実行したテスト）。
- dogfooding で見つけた Ywa の改善点と、直したファイル（あれば）。
