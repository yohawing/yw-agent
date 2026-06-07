---
name: ywa
description: yw-agent (Agentlet) の単一入口。調査・テスト・レビュー・局所修正を Agentlet の短命サブエージェント (researcher / tester / reviewer / fixer) に委譲し、返ってきた構造化 JSON (WorkerResult) を検証してから次の判断をする。Agentlet 自体を dogfooding しながら改善する作業もここで扱う。ユーザーが「ywa」「agentlet に投げて」「サブエージェントで調べて/テストして/レビューして/直して」「worker を回して」「agentlet を dogfooding」などと言ったときに使う。
argument-hint: "<research|test|review|fix|タスク内容> [--backend pi|codex]"
---

# ywa — Agentlet 入口

あなた（リード agent）が親。Agentlet は使い捨ての worker。**スコープ決め・監視・結果の検証・フォールバック・最終報告はすべてあなたが持つ。** Agentlet は backend (`pi` / `codex`) を subprocess 起動し、常に1行の `WorkerResult` JSON を返す。

目的は2つ同時:
1. 小さな仕事を委譲して開発を進める。
2. 返ってきた結果の質から Agentlet 自身の改善点を見つける（dogfooding）。

## ルーティング（ロール選択）

| 依頼 | role | 権限 |
|---|---|---|
| コードベース調査・箇所特定 | researcher | read 系のみ（編集禁止） |
| diff / 対象のリスク指摘 | reviewer | read 系のみ（編集禁止） |
| テスト/型/lint 実行と失敗診断 | tester | + bash |
| 最小の局所修正＋検証 | fixer | + edit, write, bash |

迷ったら read-only の researcher / reviewer から始める。大きな仕事は**短命1単位**に割ってから渡す。

## 起動

リポジトリルートから起動ラッパーを使う（pi をソースから解決、`.env.local` の API キーを読み込む）。

```powershell
./agentlet-test.ps1 run <role> --task .agentlet/tasks/<name>.json --pretty   # Windows
```
```bash
./agentlet-test.sh  run <role> "タスク内容" --cwd <path> --pretty            # macOS / Linux
```

直接でも可: `npx tsx packages/agentlet/src/cli.ts run <role> "..."`。

### backend とモデル

- `--backend pi`（既定）— OpenRouter 等を従量で利用。Windows でも安定。各ロールの policy 既定は `openrouter` / `deepseek/deepseek-v4-flash`。`run <role>` だけで動く。
- `--backend codex` — `codex exec` 経由で **Codex/ChatGPT サブスク枠**の `gpt-5.3-codex-spark` を利用（要 `codex login`）。コスパ重視。
  - codex は policy の OpenRouter モデル id（`/` 入り）を無視し、既定 `gpt-5.3-codex-spark` を使う（`AGENTLET_CODEX_MODEL` / slash 無し `--model` で上書き）。
  - **Windows 注意**: codex の sandbox が壊れているため既定で bypass（unsandboxed）になる。role プロンプト＋git-diff 検証は効くが OS の sandbox 保証は無い。`AGENTLET_CODEX_SANDBOX` で変更可。
- 別モデルを試すときだけ `--model <id>`（pi は `--provider <name>` も）。

## タスクファイル

`.agentlet/tasks/<name>.json`（使い捨てなら `--task` 省略で末尾のタスク文でも可）。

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

## 結果の扱い（status で分岐）

- `ok` — 観測上は成功。`changed_files` を git で確認し、必要なら tests を再実行して受け入れる。
- `no_change` — 何も変わっていない。fixer なら期待と違う → タスクを具体化して再委譲、または自分で実装。
- `failed` — `failure_reason` を見る（`test_failed` / `provider_error` / `missing_final_result` / `schema_validation_error` / `context_overflow`）。
- `timeout` — `idle_timeout` 等。スコープが大きすぎる兆候。さらに割って再委譲。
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

宣言と実態がズレたら、それは Agentlet のバグ（観測 / 分類 / プロンプトのどれか）。

## dogfooding フィードバック（改善ループ）

委譲のたびに「契約が崩れた点」を拾い、該当箇所を直す。

- summary が空/的外れ・JSON ブロックが出ない → `packages/agentlet/src/roles/<role>.md`（codex 固有の挙動なら `packages/agentlet/src/backends/codex.ts` の prompt 構築）
- status / failure_reason の誤分類 → `packages/agentlet/src/runner/failure-classifier.ts`
- changed_files / commands_run が実態とズレる → `packages/agentlet/src/runner/observer.ts` または `diff.ts`、`run.ts`
- tests.ran/passed の推定がおかしい → `packages/agentlet/src/runner/result-builder.ts`
- すぐ idle/timeout・既定モデル変更 → `packages/agentlet/src/policies/<role>.json`
- backend 起動・イベント変換の不具合 → `packages/agentlet/src/backends/{pi,codex,spawn-util}.ts`

直したら該当ユニットテストを更新し、`packages/agentlet` で `node ../../node_modules/vitest/dist/cli.js --run` を通す。コード変更後はルートで `npm run check`。

## 安全

- researcher / reviewer は読み取り専用。編集が起きたらバグ報告。
- fixer が**このリポジトリ自身**を編集する場合は worktree か `allowed_paths` 限定で（同一 cwd の並行セッションを踏むため。AGENTS.md 参照）。
- commit / push は Agentlet にさせない。

## フォールバック

Agentlet が `provider_error` / `timeout` / `missing_final_result` を繰り返す、または出力が使い物にならないときは、同じタスクをあなたが直接引き取り、「Agentlet が（理由）で失敗したので引き取った」と報告する。ログ（`.agentlet/logs/...`）は保全する。

## 成果報告

- 委譲した role / backend / モデルと、返ってきた `status` / `failure_reason`。
- 検証結果（git diff・再実行したテスト）。
- dogfooding で見つけた Agentlet の改善点と、直したファイル（あれば）。
