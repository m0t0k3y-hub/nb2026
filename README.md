# nb2026

[Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview)（SEP-2640, `io.modelcontextprotocol/skills`）で Agent Skills を配信する MCP サーバー。Cloudflare Workers 上で動作する。

## 構成

| パス | 内容 |
|---|---|
| `skills/` | 配信するスキル。`SKILL.md` を含むフォルダ 1 つが 1 スキル（`name` はフォルダ名と一致させる） |
| `scripts/bundle-skills.mjs` | `skills/` を `src/generated/skills.ts` に埋め込む（Workers にはファイルシステムがないため） |
| `src/index.ts` | Worker 本体。`@modelcontextprotocol/server` v2.4.0 の `SkillsExtension` + `memorySkillFiles` で配信 |
| `test/` | Worker を in-process で呼び、`SkillsClient` で一覧・読み込み・digest 検証を確認 |

## 使い方

```bash
npm install
npm run dev        # http://localhost:8787/mcp
npm test
npm run typecheck
npm run deploy
```

`dev` / `test` / `typecheck` / `deploy` の前に `build:skills` が自動で走る。

## スキルの追加

1. `skills/<name>/SKILL.md` を作り、frontmatter に `name`（= フォルダ名）と `description` を書く
2. 補助ファイルは同じフォルダ配下に置き、`SKILL.md` から相対パスで参照する
3. `npm test` で一覧に出ることを確認する（テストの期待値も更新する）

## 開発フロー (GitHub Flow)

1. `main` は常にデプロイ可能な状態に保つ
2. 作業は `main` から説明的な名前のブランチを切る (例: `feature/add-tool-xxx`)
3. こまめにコミットし、リモートへ push する
4. Pull Request を作成してレビューを受ける
5. レビュー・CI 通過後に `main` へマージする
6. マージ後すぐにデプロイする
