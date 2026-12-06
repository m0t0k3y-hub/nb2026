# nb2026

[Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview)（SEP-2640, `io.modelcontextprotocol/skills`）で Agent Skills を配信する MCP サーバー。Cloudflare Workers 上で動作し、OAuth 2.1（Google サインイン + メール許可リスト）で保護する。

## 構成

| パス | 内容 |
|---|---|
| `skills/` | 配信するスキル。`SKILL.md` を含むフォルダ 1 つが 1 スキル（`name` はフォルダ名と一致させる） |
| `scripts/bundle-skills.mjs` | `skills/` を `src/generated/skills.ts` に埋め込む（Workers にはファイルシステムがないため） |
| `src/mcp.ts` | MCP エンドポイント。`@modelcontextprotocol/server` v2.4.0 の `SkillsExtension` + `memorySkillFiles` で配信 |
| `src/provider.ts` / `src/index.ts` | `@cloudflare/workers-oauth-provider` で `/mcp` を保護。Worker 自身が認可サーバー |
| `src/auth-handler.ts` / `src/google.ts` | 同意画面（`/authorize`）、Google サインイン、`/callback` での許可リスト判定 |
| `test/` | スキル配信（`SkillsClient` で一覧・読み込み・digest 検証）と OAuth フロー全体（DCR → 同意 → Google → トークン → MCP） |

## 認証の仕組み

- `/mcp` はトークンなしだと `401` と `WWW-Authenticate: Bearer resource_metadata=...` を返す（RFC 9728）
- クライアント登録は CIMD（ChatGPT 推奨）と DCR（`/oauth/register`）の両方に対応。PKCE は S256 のみ
- 認可レスポンスに `iss` を付ける（RFC 9207）ので、ChatGPT の固定リダイレクト `https://chatgpt.com/connector_platform_oauth_redirect` が使える
- トークンの audience は `${PUBLIC_URL}/mcp`（RFC 8707）。スコープは `skills:read`
- 同意画面で許可 → Google でサインイン → `ALLOWED_EMAILS` にある確認済みメールだけトークンを発行

## Google OAuth の設定（初回のみ）

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを選び、「Google Auth Platform」（OAuth 同意画面）を設定する。対象は「外部」、スコープは `openid` と `email` だけでよい。テスト中はテストユーザーに自分のアカウントを追加する
2. 「クライアント」→「クライアントを作成」→ 種類「ウェブ アプリケーション」。承認済みのリダイレクト URI に次を登録する
   - `https://nb2026.m0t0k3y.workers.dev/callback`
   - `http://localhost:8787/callback`（ローカル開発用）
3. 発行された値を Worker の secret に登録する（許可するメールはリポジトリに書かない）

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put ALLOWED_EMAILS   # 例: alice@gmail.com,bob@example.com
```

ローカル開発では `.dev.vars.example` を `.dev.vars` にコピーして値を入れる（`.dev.vars` は gitignore 済み）。

## クライアントからの接続

- **ChatGPT**: [chatgpt.com/plugins](https://chatgpt.com/plugins) →「+」→「Add custom MCP server」→ URL に `https://nb2026.m0t0k3y.workers.dev/mcp`、認証は OAuth
- **Claude Code**: `claude mcp add --transport http nb2026 https://nb2026.m0t0k3y.workers.dev/mcp` のあと、セッション内の `/mcp` から認証する

## 使い方

```bash
npm install
npm run dev        # http://localhost:8787/mcp（.dev.vars が必要）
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
