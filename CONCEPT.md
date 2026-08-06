以下、いままでの話をプロダクトコンセプトとして整理します。

# Product Concept: **Ywa**

**Codex / Claude Code から呼び出せる、短命・構造化・失敗に強いサブエージェント実行基盤。**

## 一言でいうと

**「賢いcoding agent」ではなく、親エージェントから安全に叩ける“使い捨てworker runtime”。**

Codexを親にして、実装・調査・テスト・レビューなどの小さな仕事を、Pi AgentやCodex Sparkなどの軽量backendに投げる。
その代わり、timeout、失敗理由、JSON schema、diff検出、権限制御はruntime側が強制する。

## 背景

Claude Code、OpenCode、Codex CLIなどは便利だが、サブエージェントとして外部CLIから叩くと問題が出やすい。

```text
・無言timeoutする
・長時間編集しない
・最終結果を返さない
・失敗理由が曖昧
・トークン効率が悪い
・CLIから機械的に叩きづらい
・親エージェントから見た実行契約が弱い
```

特に、Codexの下で「調査担当」「テスト担当」「実装修正担当」として使うには、
LLMの賢さよりも **実行契約の堅さ** が重要になる。

## 解く問題

親エージェントは、サブエージェントにこう振る舞ってほしい。

```text
・短時間で終わる
・黙らない
・落ちるなら理由を返す
・勝手に広範囲を編集しない
・必ず構造化JSONで返す
・何を読んだか、何を変えたか、何を実行したかが残る
・失敗しても親が次の判断をできる
```

Ywaは、この「親から見て扱いやすいworker」を作るためのruntime。

## コンセプト

```text
Codex / Claude Code
  ↓
Ywa Runner
  ↓
Pi Agent / Codex exec / OpenCode / direct API
  ↓
gpt-5.3-codex-spark など
```

Ywaはagent本体ではなく、**agentを安全なworkerとして使うためのラッパー層**。

Pi Agentは、その中でも有力なbackend。
理由は、軽量で、JSON/RPC modeがあり、toolやpromptを薄く保てるから。

## コア思想

### 1. 賢さより契約

サブエージェントは自然文で頑張る存在ではなく、必ずこのような結果を返す。

```json
{
  "status": "ok | failed | timeout | blocked | no_change",
  "summary": "何をしたか",
  "changed_files": [],
  "commands_run": [],
  "tests": {
    "ran": false,
    "passed": null,
    "details": ""
  },
  "failure_reason": null,
  "next_action": null
}
```

### 2. 長時間自律より短命worker

大きな実装を丸投げしない。

```text
悪い:
  この機能を全部実装して

良い:
  src/auth/session.ts の型エラーだけ直して。
  編集はこのファイルだけ。
  テストは pnpm test auth のみ。
```

### 3. 失敗処理はLLMに任せない

LLMが失敗理由を返さなくても、runnerが分類する。

```text
missing_final_result
schema_validation_error
idle_timeout
tool_timeout
no_file_changed
test_failed
permission_blocked
scope_violation
provider_error
context_overflow
```

### 4. 権限はroleごとに狭くする

```text
researcher:
  read, grep, find, ls

reviewer:
  read, grep, find, ls

tester:
  read, grep, find, ls, bash test/lint/typecheck only

implementer:
  read, grep, find, ls, apply_patch, limited bash
```

### 5. backendは差し替え可能

Pi固定にしない。

```text
backend:
  - pi
  - codex exec
  - opencode
  - claude -p
  - direct OpenAI API
  - direct Anthropic API
  - local model
```

ただし、親に返す形式は常に同じ。

## プロダクトの形

CLI中心。

```bash
ywa run research --task task.json --backend pi
ywa run test --task task.json --backend pi
ywa run fix --task task.json --backend codex-spark
ywa run review --task task.json --backend pi
```

Codexからはこう叩ける。

```bash
ywa run tester \
  --task .ywa/tasks/test-auth.json \
  --backend pi \
  --model gpt-5.3-codex-spark
```

返り値は常に機械可読。

```json
{
  "status": "failed",
  "role": "tester",
  "summary": "auth.test.ts failed because mock session lacks expiresAt.",
  "changed_files": [],
  "commands_run": ["pnpm test auth.test.ts"],
  "failure_reason": "test_failed",
  "next_action": "Patch the auth test fixture."
}
```

## Piカスタムの位置づけ

Piを「全部入りcoding agent」として育てるのではなく、
**Ywaの軽量backend** として育てる。

```text
Piの役割:
  ・LLM worker
  ・tool execution
  ・JSON/RPC event stream
  ・role prompt / skills

Ywaの役割:
  ・timeout
  ・heartbeat監視
  ・schema validation
  ・diff検出
  ・失敗分類
  ・log保存
  ・permission policy
  ・backend routing
```

この分離が重要。

## 5.3 Sparkの使いどころ

`gpt-5.3-codex-spark` は、Ywaの軽量worker backendとして相性がよい。

向いているもの。

```text
・read-only調査
・grepベースの探索
・test failure要約
・diff review
・小さい1ファイル修正
・型エラーの局所修正
```

向いていないもの。

```text
・大きな設計判断
・長時間の自律実装
・広範囲リファクタ
・最終責任を持つ実装判断
```

つまり、Sparkは「親」ではなく「worker」に向いている。

## MVP

最初に作るべき最小構成。

```text
1. ywa run コマンド
2. Pi backend
3. role別prompt: researcher / tester / reviewer / fixer
4. JSON schema validation
5. idle timeout / hard timeout
6. stdout / stderr / jsonl log保存
7. git diff検出
8. failure_reason分類
```

MVPでは、複雑なTUIやagent間通信は不要。

## ディレクトリ構成案

```text
ywa/
  runner/
    run.ts
    timeout.ts
    schema.ts
    diff.ts
    process.ts
    failure-classifier.ts

  backends/
    pi.ts
    codex.ts
    opencode.ts
    claude.ts

  roles/
    researcher.md
    tester.md
    reviewer.md
    fixer.md

  schemas/
    worker-result.schema.json

  skills/
    test-diagnoser/
    diff-reviewer/
    minimal-fixer/

  policies/
    researcher.json
    tester.json
    fixer.json
```

## Role設計

### Researcher

目的: コードベース調査。編集禁止。

```text
入力:
  調べたいこと、対象path、制約

出力:
  summary, evidence, relevant_files, uncertainty

禁止:
  file edit, test execution, install, network
```

### Tester

目的: テスト実行と失敗原因の分類。

```text
入力:
  test command, 対象path, 期待結果

出力:
  tests.ran, tests.passed, failure_reason, failing_cases

許可:
  npm test, pnpm test, pytest, vitest, tsc, eslint など限定
```

### Reviewer

目的: diff review。編集禁止。

```text
入力:
  git diff

出力:
  risk, issues, suggested_next_action

禁止:
  edit
  diff_only時のfilesystem read/grep/find（明示許可=allowed_paths がない限り）
  .git / .agentlet / .claude* / target の読み取り（既定でdenied_paths）
  git がignoreするパスの読み取り（deny_gitignored: git check-ignore で機械判定）
```

diff_only時にfilesystemへ手を伸ばす、またはdenied_pathsを読むと、
runnerが scope_violation として分類し status=blocked で返す
（timeoutに紛れず、何が範囲外だったかが extra.scope_violations に残る）。

### Fixer

目的: 局所修正。

```text
入力:
  対象ファイル、変更目的、許可範囲、テストコマンド

出力:
  changed_files, summary, tests, remaining_risk

制約:
  apply_patch中心
  変更範囲を限定
```

## 差別化

Claude Code / OpenCode / Codex CLIとの違い。

```text
Claude Code / OpenCode:
  人間が対話して使うcoding agent

Ywa:
  親エージェントがCLIから叩くworker runtime
```

```text
Codex exec:
  完成度の高い非対話agent CLI

Ywa:
  複数backendを統一契約で扱うrunner
```

```text
Pi Agent:
  軽量coding agent harness

Ywa:
  Piをサブエージェント化する実行基盤
```

## プロダクトの価値

一番の価値は、**親Codexが安心して仕事を分投げできること**。

親Codexから見て、サブエージェントがこう見える。

```text
・成功した
・失敗した
・timeoutした
・何も変えなかった
・テストが落ちた
・権限で止まった
・次にやるべきことがある
```

曖昧な自然文ではなく、判断可能な状態で返る。

## タグライン案

```text
Ywa
Reliable subagents for coding agents.
```

日本語なら。

```text
親エージェントから叩ける、失敗に強い小さなworker runtime。
```

または、

```text
Coding agentのための、短命・構造化・観測可能なサブエージェント基盤。
```

## 最終コンセプト文

**Ywaは、CodexやClaude CodeからCLI経由で呼び出せる、サブエージェント専用runtimeです。Pi AgentやCodex Sparkなどの軽量backendを使い、調査・テスト・レビュー・局所修正を短命workerとして実行します。各workerはroleごとにtool権限を制限され、結果は必ずJSON schemaで返されます。無言timeout、最終結果欠落、編集なし終了、テスト失敗、権限ブロックなどはrunnerが検出・分類し、親エージェントが次の判断をできる形で返します。**

## まとめ

作るべきものは、**新しいClaude Codeではない**です。

作るべきものは、

```text
Codexから叩ける
Pi/Sparkベースの
短命worker runtime
```

です。

キーワードは、

```text
短命
構造化
観測可能
失敗に強い
権限が狭い
backend差し替え可能
```
