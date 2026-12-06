// Shared HTML for the website and the OAuth pages.

export const escape = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

const STYLE = `
:root{--bg:#fafaf9;--fg:#1c1917;--muted:#57534e;--card:#fff;--line:#e7e5e4;--accent:#2563eb;--accent-fg:#fff;--danger:#b91c1c;--warn:#b45309}
@media (prefers-color-scheme:dark){:root{--bg:#0c0a09;--fg:#f5f5f4;--muted:#a8a29e;--card:#1c1917;--line:#292524;--accent:#60a5fa;--accent-fg:#0c0a09;--danger:#f87171;--warn:#fbbf24}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;line-height:1.7}
header,main,footer{max-width:48rem;margin:0 auto;padding:0 1rem}
header{display:flex;justify-content:space-between;align-items:center;padding-top:1rem;padding-bottom:1rem;border-bottom:1px solid var(--line)}
header a.brand{font-weight:700;color:var(--fg);text-decoration:none}
main{padding-top:2rem;padding-bottom:3rem}
footer{color:var(--muted);font-size:.85rem;padding-bottom:2rem}
footer a{color:var(--muted)}
h1{font-size:1.6rem;line-height:1.3;margin:0 0 1rem}
h2{font-size:1.15rem;margin:2rem 0 .5rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:1rem 1.25rem;margin:1rem 0}
.muted{color:var(--muted)}
.warn{color:var(--warn)}
code{background:var(--line);padding:.1rem .35rem;border-radius:4px;font-size:.9em;word-break:break-all}
.btn{display:inline-block;font:inherit;font-weight:600;padding:.6rem 1.2rem;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:var(--accent-fg);text-decoration:none;cursor:pointer}
.btn.secondary{background:transparent;color:var(--fg);border-color:var(--line)}
.btn.danger{background:transparent;color:var(--danger);border-color:var(--danger)}
form.inline{display:inline}
ul.skills{padding-left:1.2rem}
.terms h2{font-size:1.05rem}
.terms ol{padding-left:1.4rem}
.note{font-size:.9rem}
nav{display:flex;align-items:center;gap:.75rem;flex-wrap:wrap}
.navlink{color:var(--fg);text-decoration:none;font-size:.95rem}
.btn.small{font-size:.85rem;padding:.3rem .7rem}
.badge{display:inline-block;font-size:.75rem;font-weight:600;padding:.05rem .5rem;border-radius:999px;border:1px solid var(--line);margin-left:.4rem;vertical-align:middle}
.badge.active{color:#15803d;border-color:#86efac}
.badge.suspended{color:var(--danger);border-color:var(--danger)}
.badge.admin{color:var(--accent);border-color:var(--accent)}
.member{display:flex;justify-content:space-between;gap:1rem;flex-wrap:wrap;align-items:center}
.member .meta{font-size:.85rem;color:var(--muted)}
.member .actions{display:flex;gap:.4rem;flex-wrap:wrap}
.toolbar{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;margin:1rem 0}
.toolbar input{font:inherit;padding:.45rem .7rem;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg);flex:1;min-width:12rem}
.flash{border-left:4px solid var(--accent)}
.pager{display:flex;justify-content:space-between;margin-top:1rem}
.flash.error{border-left-color:var(--danger)}
.field{margin:1.1rem 0}
.field label{display:block;font-weight:600;margin-bottom:.3rem}
.field input:not([type]),.field textarea{width:100%;font:inherit;padding:.5rem .7rem;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg)}
.field textarea{resize:vertical}
.field.check label{font-weight:400}
fieldset.field{border:0;padding:0}
fieldset.field legend{font-weight:600;margin-bottom:.3rem;padding:0}
.field label.choice{display:inline-block;font-weight:400;margin:0 1rem .4rem 0}
.field #gender_note{margin-top:.2rem}
.field .meta{font-size:.85rem;color:var(--muted);margin-top:.2rem}
`;

export interface PageOptions {
    status?: number;
    headers?: Headers;
    /** Shows the logout button when someone is signed in. */
    signedIn?: boolean;
    /** Shows the link to the admin page. */
    admin?: boolean;
}

export function page(title: string, body: string, options: PageOptions = {}): Response {
    const headers = options.headers ?? new Headers();
    headers.set('Content-Type', 'text/html; charset=utf-8');
    if (!headers.has('X-Frame-Options')) headers.set('X-Frame-Options', 'DENY');
    const nav = options.signedIn
        ? `<nav>${options.admin ? '<a class="navlink" href="/admin">会員管理</a>' : ''}<a class="navlink" href="/profile">プロフィール</a><a class="navlink" href="/account">アカウント</a><form method="post" action="/logout" class="inline"><button class="btn secondary">ログアウト</button></form></nav>`
        : '';
    return new Response(
        `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title><style>${STYLE}</style></head><body>
<header><a class="brand" href="/">nb2026</a>${nav}</header>
<main>${body}</main>
<footer><a href="/terms">利用規約</a> · <a href="/privacy">プライバシー</a></footer>
</body></html>`,
        { status: options.status ?? 200, headers }
    );
}
