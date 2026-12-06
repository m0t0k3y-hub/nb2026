# nb2026

[Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview)（SEP-2640, `io.modelcontextprotocol/skills`）で Agent Skills を配信する MCP サーバー。Cloudflare Workers 上で動作し、OAuth 2.1 で保護する。Web サイトで Google アカウントで登録した会員だけが MCP に接続できる。

## 構成

| パス | 内容 |
|---|---|
| `skills/` | 配信するスキル。`SKILL.md` を含むフォルダ 1 つが 1 スキル（`name` はフォルダ名と一致させる） |
| `scripts/bundle-skills.mjs` | `skills/` を `src/generated/skills.ts` に埋め込む（Workers にはファイルシステムがないため） |
| `src/mcp.ts` | MCP エンドポイント。`@modelcontextprotocol/server` v2.4.0 の `SkillsExtension` + `memorySkillFiles` で配信 |
| `src/provider.ts` / `src/index.ts` | `@cloudflare/workers-oauth-provider` で `/mcp` を保護。Worker 自身が認可サーバー |
| `src/auth-handler.ts` / `src/google.ts` | MCP の同意画面（`/authorize`）、Google サインイン、`/callback` での会員判定 |
| `src/site/site.ts` | 会員サイト（`/` 登録・ログイン、`/account`、`/logout`、`/account/delete` 退会、`/terms` 利用規約、`/privacy`） |
| `src/site/admin.ts` | 会員管理画面（`/admin`、管理者のみ） |
| `src/site/profile.ts` / `src/profiles.ts` | 会員のプロフィール（`/profile`）。MCP ツール `get_user_profile` / `update_user_profile` でスキルから読み書きできる |
| `src/users.ts` / `migrations/` | D1 の会員（`users`）とログインセッション（`sessions`） |
| `test/` | スキル配信、会員サイト、OAuth フロー全体（DCR → 同意 → Google → 会員判定 → トークン → MCP）。D1 は Node 組み込みの SQLite で代用 |

## プロフィールとスキル

会員は `/profile` で、呼んでほしい名前・性別（任意）・仕事や立場・好きなこと・相談の前に知っておいてほしいことを書ける。

- MCP ツール `get_user_profile` は、**接続しているその会員自身の** プロフィールだけを返す（トークンの会員 ID で D1 から取得）
- MCP ツール `update_user_profile` は、渡した項目だけをその会員自身のプロフィールに保存する（空文字で消去）。文字数の上限はページと同じ
- 「AI アシスタントにプロフィールを読み書きさせる」をオフにすると、読み取りも更新もできない
- 性別は「答えない（既定）／女性／男性／ノンバイナリー／その他（自分の言葉で書く、50 文字まで）」から選ぶ。D1 には `gender`（`''`・`female`・`male`・`nonbinary`・`other`）と `gender_note` で保存し、AI には「女性」「ノンバイナリー」や本人の言葉としてそのまま渡す。ツールの説明とスキルで、性別で話し方や助言を変えないこと、空欄のときに推測しないことを指示している
- 最後に誰が更新したかを `profiles.updated_via`（`web` / `ai`）に記録し、`/profile` に「AI アシスタントが更新」と表示する
- 保存した内容は再接続なしで次のリクエストから反映される
- 相談スキル（`jun-chan-consultation`、`shiori-chan-consultation`）は、会話の始めに `get_user_profile` を呼び、相談者が望んだときだけ確認してから `update_user_profile` で残すよう SKILL.md に書いてある（相談内容そのものは保存しない）。ほかのスキルでも同じ一文を書けば使える

## 認証の仕組み

- `/mcp` はトークンなしだと `401` と `WWW-Authenticate: Bearer resource_metadata=...` を返す（RFC 9728）
- クライアント登録は CIMD（ChatGPT 推奨）と DCR（`/oauth/register`）の両方に対応。PKCE は S256 のみ
- 認可レスポンスに `iss` を付ける（RFC 9207）ので、ChatGPT の固定リダイレクト `https://chatgpt.com/connector_platform_oauth_redirect` が使える
- トークンの audience は `${PUBLIC_URL}/mcp`（RFC 8707）。スコープは `skills:read`
- 同意画面で許可 → Google でサインイン → D1 に **有効な会員** として登録済みの Google アカウント（`sub` で照合）だけトークンを発行。未登録なら登録ページへ案内する
- MCP リクエストのたびに会員の状態を確認するので、利用停止（`status = 'suspended'`）や退会は即座に反映される。退会時は発行済みの OAuth グラントも取り消す

## 会員の管理

管理者（`role = 'admin'`）は `/admin` で会員の検索、利用停止・再開、管理者の付け外し、削除ができる。管理者以外には `/admin` は存在しないページ（404）に見える。自分自身は変更できない。

- 利用停止: MCP に接続できなくなり、Web サイトからもログアウトされる。再開すると以前に許可した接続はそのまま使える
- 削除: 会員情報と、許可済みの MCP 接続（OAuth グラント）を取り消す

最初の管理者はコマンドで指定する（その会員が先にサイトで登録している必要がある）。

```bash
npx wrangler d1 execute nb2026 --remote --command "UPDATE users SET role = 'admin' WHERE email = 'you@example.com'"
```

コマンドで直接操作することもできる。

```bash
# 会員一覧
npx wrangler d1 execute nb2026 --remote --command "SELECT email, status, datetime(created_at, 'unixepoch') FROM users"
# 利用停止 / 再開
npx wrangler d1 execute nb2026 --remote --command "UPDATE users SET status = 'suspended' WHERE email = 'someone@example.com'"
npx wrangler d1 execute nb2026 --remote --command "UPDATE users SET status = 'active' WHERE email = 'someone@example.com'"
```

## Google OAuth の設定（初回のみ）

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを選び、「Google Auth Platform」（OAuth 同意画面）を設定する。対象は「外部」、スコープは `openid` と `email` だけでよい。テスト中はテストユーザーに自分のアカウントを追加する
2. 「クライアント」→「クライアントを作成」→ 種類「ウェブ アプリケーション」。承認済みのリダイレクト URI に次を登録する
   - `https://nb2026.m0t0k3y.workers.dev/callback`
   - `http://localhost:8787/callback`（ローカル開発用）
3. 発行された値を Worker の secret に登録する

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

4. 一般公開するときは、OAuth 同意画面を「本番環境」に切り替える（テスト中はテストユーザーしかサインインできない）。アプリのホームページに `https://nb2026.m0t0k3y.workers.dev/`、プライバシーポリシーに `https://nb2026.m0t0k3y.workers.dev/privacy`、利用規約に `https://nb2026.m0t0k3y.workers.dev/terms` を指定する

ローカル開発では `.dev.vars.example` を `.dev.vars` にコピーして値を入れ、`npx wrangler d1 migrations apply nb2026 --local` でローカルの D1 を作る（`.dev.vars` は gitignore 済み）。

## デプロイ

スキーマを変えたときは、デプロイ前に本番の D1 にマイグレーションを適用する。

```bash
npx wrangler d1 migrations apply nb2026 --remote
npm run deploy
```

## クライアントからの接続

先に `https://nb2026.m0t0k3y.workers.dev/` で登録しておく（接続時と同じ Google アカウント）。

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
