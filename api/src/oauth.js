// 第三方账号登录（谷歌、微软）：标准 OpenID Connect 授权码流程 + PKCE，不用第三方库、不在网页里加载对方的脚本。
//
// 隐私：只申请 openid 权限。对方只给我们一个"这个人在本站的固定编号"(sub)，不给邮箱、姓名、头像；
// 这个编号我们也只存 SHA-256 哈希。
//
// 流程：
//   1. 账号页按钮 → GET /api/auth/<provider>/start   设一个 10 分钟的临时 Cookie（state、PKCE、nonce），跳转到对方
//   2. 对方登录完 → GET /api/auth/<provider>/callback  核对 state，用授权码换 id_token，取出 sub
//   3. 已绑定 → 直接登录；未绑定 → 跳回账号页让用户选用户名和显示名（POST /api/oauth/register）
//
// 需要在 Cloudflare 后台设置的机密（没设置时对应按钮自动隐藏）：
//   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
//   MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET

import { HttpError, json, randomId, sha256, today, createSession, currentUser, requireUser, checkUsername, checkDisplayName, limit, publicUser, safeEqual } from "./index.js";

const PROVIDERS = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    validIssuer: (c) => c.iss === "https://accounts.google.com" || c.iss === "accounts.google.com",
    clientId: (env) => env.GOOGLE_CLIENT_ID,
    secret: (env) => env.GOOGLE_CLIENT_SECRET,
    extra: { prompt: "select_account" },
  },
  microsoft: {
    // common：个人微软账号（Outlook/Hotmail/Xbox）和工作学校账号都可以
    authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    validIssuer: (c) => /^[0-9a-f-]{36}$/.test(c.tid || "") && c.iss === `https://login.microsoftonline.com/${c.tid}/v2.0`,
    clientId: (env) => env.MICROSOFT_CLIENT_ID,
    secret: (env) => env.MICROSOFT_CLIENT_SECRET,
    extra: { prompt: "select_account", response_mode: "query" },
  },
};

const FLOW = "gd_oa"; // 跳转期间的临时 Cookie
const PENDING = "gd_op"; // 新用户选用户名期间的临时 Cookie
const PENDING_MIN = 15;
const ACCOUNT_PAGE = "/zh/account/";

// 已配置好的登录方式（账号页据此显示按钮）
export function configuredProviders(env) {
  return Object.keys(PROVIDERS).filter((p) => PROVIDERS[p].clientId(env) && PROVIDERS[p].secret(env));
}

function provider(name, env) {
  const p = PROVIDERS[name];
  if (!p || !p.clientId(env) || !p.secret(env)) throw new HttpError(404, "这个登录方式还没有开通");
  return p;
}

const redirectUri = (url, name) => `${url.origin}/api/auth/${name}/callback`;

// ---------------- 1. 出发 ----------------
export async function oauthStart(request, url, env, name) {
  const p = provider(name, env);
  await limit(request, env, "oauth");
  const mode = url.searchParams.get("mode") === "link" ? "link" : "login";
  const state = randomId(24);
  const verifier = randomId(32);
  const nonce = randomId(16);
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({
    client_id: p.clientId(env),
    redirect_uri: redirectUri(url, name),
    response_type: "code",
    scope: "openid",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...p.extra,
  });
  return redirect(`${p.authorize}?${q}`, [flowCookie([name, mode, state, verifier, nonce].join("."), 600)]);
}

// ---------------- 2. 回来 ----------------
export async function oauthCallback(request, url, env, name) {
  const back = (q, cookies = []) => redirect(`${ACCOUNT_PAGE}?${new URLSearchParams(q)}`, [flowCookie("", 0), ...cookies]);
  let p;
  try {
    p = provider(name, env);
  } catch {
    return back({ oauth: "error" });
  }
  if (url.searchParams.get("error")) return back({ oauth: "cancel" }); // 用户在对方页面点了取消

  const flow = (readCookie(request, FLOW) || "").split(".");
  const [fName, mode, state, verifier, nonce] = flow;
  if (flow.length !== 5 || fName !== name || !safeEqual(state, url.searchParams.get("state") || ""))
    return back({ oauth: "expired" });

  let sub;
  try {
    sub = await exchange(p, env, url, name, url.searchParams.get("code") || "", verifier, nonce);
  } catch (e) {
    console.error("oauth exchange failed", name, e && e.message);
    return back({ oauth: "error" });
  }
  const subjectHash = await sha256(`${name}:${sub}`);
  const link = await env.DB.prepare("SELECT user_id FROM oauth_links WHERE provider = ? AND subject_hash = ?")
    .bind(name, subjectHash)
    .first();

  // 已登录的用户在账号页绑定
  if (mode === "link") {
    const user = await currentUser(request, env);
    if (!user) return back({ oauth: "expired" });
    if (link) return back({ oauth: link.user_id === user.id ? "linked" : "taken", p: name });
    const has = await env.DB.prepare("SELECT 1 FROM oauth_links WHERE provider = ? AND user_id = ?").bind(name, user.id).first();
    if (has) return back({ oauth: "already", p: name });
    await env.DB.prepare("INSERT INTO oauth_links (provider, subject_hash, user_id, created_at) VALUES (?, ?, ?, ?)")
      .bind(name, subjectHash, user.id, today())
      .run();
    return back({ oauth: "linked", p: name });
  }

  // 登录：已绑定的直接登录
  if (link) return back({ oauth: "ok" }, [await createSession(link.user_id, env)]);

  // 第一次来：记下这个编号，让用户选用户名
  const token = randomId(32);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM oauth_pending WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO oauth_pending (token_hash, provider, subject_hash, expires_at) VALUES (?, ?, ?, ?)").bind(
      await sha256(token),
      name,
      subjectHash,
      now + PENDING_MIN * 60
    ),
  ]);
  return back({ oauth: "new", p: name }, [pendingCookie(token, PENDING_MIN * 60)]);
}

// 用授权码换 id_token。id_token 是我们的服务器直接通过 HTTPS 从对方的令牌接口取得的，
// 按 OpenID Connect 规范（Core 3.1.3.7）可以不再验签，只核对签发方、受众、有效期和 nonce。
async function exchange(p, env, url, name, code, verifier, nonce) {
  if (!code) throw new Error("no code");
  const res = await fetch(p.token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(url, name),
      client_id: p.clientId(env),
      client_secret: p.secret(env),
      code_verifier: verifier,
    }),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok || !tok.id_token) throw new Error(`token ${res.status} ${tok.error || ""}`);
  const c = decodeJwt(tok.id_token);
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  const now = Date.now() / 1000;
  if (!p.validIssuer(c)) throw new Error("bad iss");
  if (!aud.includes(p.clientId(env))) throw new Error("bad aud");
  if (!(c.exp > now - 60)) throw new Error("expired");
  if (!c.nonce || !safeEqual(c.nonce, nonce)) throw new Error("bad nonce");
  if (!c.sub || typeof c.sub !== "string") throw new Error("no sub");
  return c.sub;
}

// ---------------- 3. 新用户选用户名 ----------------
export async function oauthRegister(request, body, env) {
  const token = readCookie(request, PENDING);
  const now = Math.floor(Date.now() / 1000);
  const pending = token
    ? await env.DB.prepare("SELECT * FROM oauth_pending WHERE token_hash = ? AND expires_at > ?").bind(await sha256(token), now).first()
    : null;
  if (!pending) throw new HttpError(400, "等待时间太长已失效，请重新点“用谷歌/微软账号登录”");

  const username = checkUsername(body.username);
  const displayName = checkDisplayName(body.displayName || body.username);
  if (await env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first())
    throw new HttpError(409, "这个用户名已经有人用了，请换一个");

  const id = randomId(16);
  const existing = await env.DB.prepare("SELECT user_id FROM oauth_links WHERE provider = ? AND subject_hash = ?")
    .bind(pending.provider, pending.subject_hash)
    .first();
  const userId = existing ? existing.user_id : id; // 同一账号在另一个标签页刚注册过：直接登录那个账号
  const steps = [env.DB.prepare("DELETE FROM oauth_pending WHERE token_hash = ?").bind(pending.token_hash)];
  if (!existing)
    steps.unshift(
      env.DB.prepare(
        "INSERT INTO users (id, username, display_name, pw_hash, recovery_hash, role, created_at) VALUES (?, ?, ?, '', '', 'user', ?)"
      ).bind(id, username, displayName, today()),
      env.DB.prepare("INSERT INTO oauth_links (provider, subject_hash, user_id, created_at) VALUES (?, ?, ?, ?)").bind(
        pending.provider,
        pending.subject_hash,
        id,
        today()
      )
    );
  await env.DB.batch(steps);

  const cookie = await createSession(userId, env);
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first();
  return json({ user: await publicUser(user, env) }, 200, [cookie, pendingCookie("", 0)]);
}

// ---------------- 解除绑定 ----------------
export async function oauthUnlink(request, body, env) {
  const user = await requireUser(request, env);
  const name = String(body.provider || "");
  if (!PROVIDERS[name]) throw new HttpError(400, "没有这个登录方式");
  const { n } = await env.DB.prepare("SELECT count(*) AS n FROM oauth_links WHERE user_id = ?").bind(user.id).first();
  if (!user.pw_hash && n <= 1) throw new HttpError(400, "这是你唯一的登录方式。请先设置密码，再解除绑定，否则就登录不了了");
  await env.DB.prepare("DELETE FROM oauth_links WHERE provider = ? AND user_id = ?").bind(name, user.id).run();
  return json({ user: await publicUser(user, env) });
}

export async function linkedProviders(userId, env) {
  const { results } = await env.DB.prepare("SELECT provider FROM oauth_links WHERE user_id = ? ORDER BY provider").bind(userId).all();
  return results.map((r) => r.provider);
}

// ---------------- 工具 ----------------
function decodeJwt(t) {
  const part = String(t).split(".")[1];
  if (!part) throw new Error("bad jwt");
  const s = atob(part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((part.length + 3) % 4));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(s, (ch) => ch.charCodeAt(0))));
}

function b64url(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function readCookie(request, name) {
  const m = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_.-]+)`));
  return m ? m[1] : null;
}

const flowCookie = (v, age) => `${FLOW}=${v}; Path=/api/auth/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
const pendingCookie = (v, age) => `${PENDING}=${v}; Path=/api/oauth/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;

function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 302, headers });
}
