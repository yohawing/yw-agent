# yw-agent — Ywa

**親エージェント（Codex / Claude Code など）から CLI で叩ける、短命・構造化・観測可能・失敗に強いサブエージェント実行基盤。**

このリポジトリは [Pi Agent Harness](https://github.com/earendil-works/pi-mono)（MIT）をフォークし、その上に **Ywa** を構築するためのモノレポです。Pi の coding agent / runtime / マルチプロバイダ LLM API をそのまま土台として活用しつつ、新パッケージ `@yohawing/ywa` を追加しています。

---

## Ywa とは

「賢い coding agent」ではなく、親エージェントから安全に叩ける **使い捨て worker runtime** です。

実装・調査・テスト・レビューといった小さな仕事を、Pi（や将来的に Codex / Claude など）の軽量 backend に投げます。ただし **実行契約は runtime 側が強制** します。

- 短時間で終わる（idle / hard タイムアウト）
- 黙らない（イベントストリームを heartbeat として監視）
- 落ちるなら理由を返す（失敗を runner が分類）
- 勝手に広範囲を編集しない（role ごとにツール権限を制限）
- 必ず構造化 JSON で返す（`WorkerResult` 契約）
- 何を読んだ・変えた・実行したかが残る（git diff / コマンド観測 / ログ保存）

詳細なコンセプトは [CONCEPT.md](CONCEPT.md) を参照してください。

### 仕組み

```text
Codex / Claude Code（親エージェント）
  ↓  ywa run <role> --task task.json
Ywa Runner   … timeout / heartbeat / schema / diff / 失敗分類 / ログ
  ↓  pi --mode json（subprocess）
Pi coding agent   … LLM worker / tool 実行 / JSON イベントストリーム
```

Ywa は Pi をライブラリとしてリンクせず、**CLI として `pi --mode json` を起動して NDJSON イベントを消費する薄い runner 層** です。これにより backend を差し替え可能に保ちます。

### 使い方

```bash
# 調査（読み取り専用）
ywa run researcher "セッション永続化の実装箇所を特定して" --cwd ../my-repo

# テスト実行と失敗診断
ywa run tester --task .ywa/tasks/test-auth.json

# 局所修正（spark などの軽量モデルを指定）
ywa run fixer --task .ywa/tasks/fix-session-types.json --model gpt-5.3-codex-spark
```

結果は常に1行の JSON として stdout に出力され、exit code は `ok` / `no_change` で `0`、それ以外で `1` です。

```json
{
  "status": "failed",
  "role": "tester",
  "summary": "auth.test.ts はモックセッションに expiresAt が無く失敗。",
  "changed_files": [],
  "commands_run": ["pnpm test auth.test.ts"],
  "tests": { "ran": true, "passed": false, "details": "1 件失敗" },
  "failure_reason": "test_failed",
  "next_action": "auth テストの fixture を修正する。"
}
```

ロール・タスクファイル・backend 解決・権限ポリシーの詳細は [packages/ywa/README.md](packages/ywa/README.md) を参照してください。

---

## パッケージ構成

| パッケージ | 説明 |
|-----------|------|
| **[@yohawing/ywa](packages/ywa)** | 本リポジトリの主役。Pi を短命・構造化・観測可能な worker として実行するサブエージェント runtime |
| **[@earendil-works/pi-coding-agent](packages/coding-agent)** | 対話型 coding agent CLI（`pi`）。Ywa の既定 backend |
| **[@earendil-works/pi-agent-core](packages/agent)** | tool calling と状態管理を備えた agent runtime |
| **[@earendil-works/pi-ai](packages/ai)** | マルチプロバイダ統合 LLM API（OpenAI / Anthropic / Google ほか） |
| **[@earendil-works/pi-tui](packages/tui)** | 差分レンダリング対応のターミナル UI ライブラリ |

---

## セットアップと開発

Node.js `>=22.19.0` が必要です。

```bash
npm install --ignore-scripts   # 依存をインストール（lifecycle スクリプトは実行しない）
npm run build                  # 全パッケージをビルド
npm run check                  # lint / format / 型チェック（テストは含まない）
./test.sh                      # テスト実行（API キーが無い場合は LLM 依存テストをスキップ）
```

### Ywa を動かす

repo root では `npx ywa` を使わず、local script から起動します。`npx ywa` は local bin が無い cwd だと npm registry の `ywa` package 解決に行くため、開発中の標準導線にはしません。

```bash
npm run ywa -- run researcher "調べたいこと"
```

一番簡単なのは起動ラッパーです。pi をこのモノレポのソースから解決し、ルートの `.env.local`（`OPENROUTER_API_KEY` など）も読み込みます。

```powershell
./ywa-test.ps1 run researcher "調べたいこと"      # Windows (PowerShell)
```
```bash
./ywa-test.sh run researcher "調べたいこと"        # macOS / Linux
```

backend は2種類:

- `--backend pi`（既定）… OpenRouter などのプロバイダを従量で利用。Windows でも安定。
- `--backend codex` … `codex exec` 経由で **Codex/ChatGPT サブスク枠**の `gpt-5.3-codex-spark` 等を利用（要 `codex login`）。コスパ重視向け。Windows では codex の sandbox が壊れているため既定で bypass（unsandboxed）になる点に注意（詳細は [packages/ywa/README.md](packages/ywa/README.md)）。

env を直接指定して任意の `pi` / `codex` を差し替えることもできます（`YWA_PI_BIN` / `YWA_PI_PREFIX_ARGS` / `YWA_CODEX_BIN` / `YWA_CODEX_MODEL` / `YWA_CODEX_SANDBOX`）。詳細は [packages/ywa/README.md](packages/ywa/README.md)。

### Pi をソースから動かす

```bash
./pi-test.sh        # macOS / Linux
./pi-test.ps1       # Windows (PowerShell)
```

### テストの実行（個別）

```bash
# パッケージのルートから特定テストを実行
cd packages/ywa
node ../../node_modules/vitest/dist/cli.js --run
```

ルートで `npm test` や `npm run build` を無条件に流す前に、[AGENTS.md](AGENTS.md) の開発ルール（コミット範囲・lockfile の扱い・変更後の `npm run check` など）を確認してください。

---

## このリポジトリの位置づけ

- 作るのは **新しい Claude Code ではなく**、Codex から叩ける Pi/Spark ベースの **短命 worker runtime** です。
- キーワード: 短命 / 構造化 / 観測可能 / 失敗に強い / 権限が狭い / backend 差し替え可能。
- Pi 本体（coding agent / runtime / ai）は上流の改善を取り込みやすいよう、可能な限り素のまま利用します。

---

## クレジット / ライセンス

- 本リポジトリは [earendil-works/pi-mono](https://github.com/earendil-works/pi-mono)（MIT）のフォークです。Pi の作者・コントリビュータに感謝します。
- ライセンス: MIT（[LICENSE](LICENSE)）
