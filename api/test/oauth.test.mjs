// 谷歌 / 微软登录：模拟对方的令牌接口，走完整个跳转流程
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { makeD1 } from "./helpers.mjs";
import worker from "../src/index.js";

const ORIGIN = "https://dao10.org";
const SECRETS = {
  GOOGLE_CLIENT_ID: "gid.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "gsecret",
  MICROSOFT_CLIENT_ID: "11111111-2222-3333-4444-555555555555",
  MICROSOFT_CLIENT_SECRET: "msecret",
};
const MS_TID = "9188040d-6c67-4c5b-b112-36a304b66dad";
const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

const jwt = (claims) => ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");

// 一个带 Cookie 罐的浏览器
function browser(env) {
  const jar = {};
  const cookieHeader = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
  const take = (res) => {
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(";");
      const i = kv.indexOf("=");
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (/Max-Age=0/.test(c) || !v) delete jar[k];
      else jar[k] = v;
    }
  };
  return {
    jar,
    async get(path) {
      const res = await worker.fetch(new Request(ORIGIN + path, { headers: { Cookie: cookieHeader() }, redirect: "manual" }), env);
      take(res);
      return res;
    },
    async post(path, body) {
      const res = await worker.fetch(
        new Request(ORIGIN + path, {
          method: "POST",
          headers: { Cookie: cookieHeader(), "Content-Type": "application/json", Origin: ORIGIN },
          body: JSON.stringify(body),
        }),
        env
      );
      take(res);
      return { status: res.status, data: await res.json() };
    },
  };
}

// 模拟对方：记下发给令牌接口的请求，返回带指定 sub 的 id_token
function fakeProvider(provider, sub, overrides = {}) {
  const calls = [];
  let nonce;
  globalThis.fetch = async (url, init) => {
    const body = new URLSearchParams(init.body);
    calls.push({ url: String(url), body });
    const claims =
      provider === "google"
        ? { iss: "https://accounts.google.com", aud: SECRETS.GOOGLE_CLIENT_ID, sub, nonce, exp: Date.now() / 1000 + 3600 }
        : { iss: `https://login.microsoftonline.com/${MS_TID}/v2.0`, tid: MS_TID, aud: SECRETS.MICROSOFT_CLIENT_ID, sub, nonce, exp: Date.now() / 1000 + 3600 };
    return new Response(JSON.stringify({ id_token: jwt({ ...claims, ...overrides }) }), { headers: { "Content-Type": "application/json" } });
  };
  return { calls, setNonce: (n) => (nonce = n) };
}

// 走一遍"点按钮 → 对方 → 回来"，返回回调的跳转地址
async function signIn(b, provider, sub, { mode, overrides, tamperState } = {}) {
  const fake = fakeProvider(provider, sub, overrides);
  const start = await b.get(`/api/auth/${provider}/start${mode ? "?mode=" + mode : ""}`);
  assert.equal(start.status, 302);
  const auth = new URL(start.headers.get("Location"));
  fake.setNonce(auth.searchParams.get("nonce"));
  const state = tamperState ? "x" + auth.searchParams.get("state") : auth.searchParams.get("state");
  const cb = await b.get(`/api/auth/${provider}/callback?code=abc&state=${state}`);
  assert.equal(cb.status, 302);
  return { auth, location: new URL(cb.headers.get("Location"), ORIGIN), calls: fake.calls };
}

test("没有配置机密时，按钮不显示、接口不可用", async () => {
  const env = { DB: makeD1() };
  const b = browser(env);
  const me = await worker.fetch(new Request(ORIGIN + "/api/me"), env);
  assert.deepEqual((await me.json()).providers, []);
  assert.equal((await b.get("/api/auth/google/start")).status, 404);
  assert.equal((await b.get("/api/auth/facebook/start")).status, 404);
});

test("谷歌：只申请 openid，带 PKCE；新用户选用户名后注册，再次登录直接进入", async () => {
  const env = { DB: makeD1(), ...SECRETS };
  const me = await worker.fetch(new Request(ORIGIN + "/api/me"), env);
  assert.deepEqual((await me.json()).providers, ["google", "microsoft"]);

  const b = browser(env);
  const { auth, location, calls } = await signIn(b, "google", "google-sub-1");
  assert.equal(auth.origin + auth.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(auth.searchParams.get("scope"), "openid", "不申请邮箱、姓名");
  assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
  assert.equal(auth.searchParams.get("redirect_uri"), "https://dao10.org/api/auth/google/callback");
  // 用 code_verifier 换令牌，且 verifier 和 challenge 对得上
  const verifier = calls[0].body.get("code_verifier");
  const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url");
  assert.equal(challenge, auth.searchParams.get("code_challenge"));
  assert.equal(calls[0].body.get("client_secret"), "gsecret");

  assert.equal(location.pathname, "/zh/account/");
  assert.equal(location.searchParams.get("oauth"), "new");
  assert.ok(!b.jar.gd_s, "还没选用户名，不应该已登录");
  assert.ok(!b.jar.gd_oa, "临时 Cookie 用完即清");

  assert.equal((await b.post("/api/oauth/register", { username: "x y", displayName: "清风" })).status, 400);
  let r = await b.post("/api/oauth/register", { username: "QingFeng", displayName: "清风" });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.username, "qingfeng");
  assert.equal(r.data.user.hasPassword, false);
  assert.deepEqual(r.data.user.logins, ["google"]);
  assert.equal(r.data.recoveryCode, undefined);
  assert.ok(b.jar.gd_s && !b.jar.gd_op);

  // 数据库里只有编号的哈希，没有原始编号
  const row = env.DB.raw.prepare("SELECT * FROM oauth_links").get();
  assert.ok(!JSON.stringify(row).includes("google-sub-1"));
  assert.equal(env.DB.raw.prepare("SELECT count(*) n FROM oauth_pending").get().n, 0);

  // 待选用户名的凭证只能用一次
  assert.equal((await b.post("/api/oauth/register", { username: "other", displayName: "x" })).status, 400);

  // 没有密码：用户名 + 空密码不能登录
  const c = browser(env);
  assert.equal((await c.post("/api/login", { username: "qingfeng", password: "" })).status, 401);

  // 另一台设备再用谷歌登录：直接进入
  const again = await signIn(c, "google", "google-sub-1");
  assert.equal(again.location.searchParams.get("oauth"), "ok");
  r = await c.post("/api/profile", { displayName: "清风二" });
  assert.equal(r.data.user.username, "qingfeng");
});

test("微软：个人账号可以登录，签发方按租户核对", async () => {
  const env = { DB: makeD1(), ...SECRETS };
  const b = browser(env);
  const { auth, location } = await signIn(b, "microsoft", "ms-sub-1");
  assert.equal(auth.host, "login.microsoftonline.com");
  assert.equal(auth.searchParams.get("scope"), "openid");
  assert.equal(location.searchParams.get("oauth"), "new");
  assert.equal((await b.post("/api/oauth/register", { username: "msuser", displayName: "微软用户" })).status, 200);

  // 冒充的签发方被拒绝
  const c = browser(env);
  const bad = await signIn(c, "microsoft", "ms-sub-1", { overrides: { iss: "https://evil.example/v2.0" } });
  assert.equal(bad.location.searchParams.get("oauth"), "error");
  assert.ok(!c.jar.gd_s);
});

test("安全：state 不符、nonce 不符、受众不符、已过期都拒绝", async () => {
  const env = { DB: makeD1(), ...SECRETS };
  const cases = [
    { tamperState: true, expect: "expired" },
    { overrides: { nonce: "wrong" }, expect: "error" },
    { overrides: { aud: "someone-else" }, expect: "error" },
    { overrides: { exp: Date.now() / 1000 - 3600 }, expect: "error" },
  ];
  for (const k of cases) {
    const b = browser(env);
    const { location } = await signIn(b, "google", "s1", k);
    assert.equal(location.searchParams.get("oauth"), k.expect, JSON.stringify(k));
    assert.ok(!b.jar.gd_s && !b.jar.gd_op);
  }
  // 没有点过按钮（没有临时 Cookie）就直接访问回调
  const b = browser(env);
  const cb = await b.get("/api/auth/google/callback?code=abc&state=xyz");
  assert.equal(new URL(cb.headers.get("Location"), ORIGIN).searchParams.get("oauth"), "expired");
  // 用户在谷歌页面点了取消
  const cancel = await b.get("/api/auth/google/callback?error=access_denied");
  assert.equal(new URL(cancel.headers.get("Location"), ORIGIN).searchParams.get("oauth"), "cancel");
  // 注册接口也要求从本站页面提交
  const res = await worker.fetch(
    new Request(ORIGIN + "/api/oauth/register", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}" }),
    env
  );
  assert.equal(res.status, 403);
});

test("老用户绑定谷歌和微软；一个谷歌账号只能绑一个本站账号；解除绑定", async () => {
  const env = { DB: makeD1(), ...SECRETS };
  const a = browser(env);
  await a.post("/api/register", { username: "olduser", password: "password1" });
  let { location } = await signIn(a, "google", "g-a", { mode: "link" });
  assert.equal(location.searchParams.get("oauth"), "linked");
  ({ location } = await signIn(a, "microsoft", "m-a", { mode: "link" }));
  assert.equal(location.searchParams.get("oauth"), "linked");
  let me = await a.post("/api/profile", { displayName: "老用户" });
  assert.deepEqual(me.data.user.logins, ["google", "microsoft"]);
  assert.equal(me.data.user.hasPassword, true);
  // 同一个本站账号不能再绑第二个谷歌账号
  ({ location } = await signIn(a, "google", "g-other", { mode: "link" }));
  assert.equal(location.searchParams.get("oauth"), "already");

  // 别人想把同一个谷歌账号绑到自己名下
  const b = browser(env);
  await b.post("/api/register", { username: "another", password: "password1" });
  ({ location } = await signIn(b, "google", "g-a", { mode: "link" }));
  assert.equal(location.searchParams.get("oauth"), "taken");

  // 用谷歌登录，进的是老账号
  const c = browser(env);
  ({ location } = await signIn(c, "google", "g-a"));
  assert.equal(location.searchParams.get("oauth"), "ok");
  assert.equal((await c.post("/api/profile", { displayName: "x" })).data.user.username, "olduser");

  // 未登录时不能绑定
  const d = browser(env);
  ({ location } = await signIn(d, "google", "g-d", { mode: "link" }));
  assert.equal(location.searchParams.get("oauth"), "expired");

  // 有密码，可以解除全部绑定
  assert.equal((await a.post("/api/oauth/unlink", { provider: "google" })).status, 200);
  me = await a.post("/api/oauth/unlink", { provider: "microsoft" });
  assert.deepEqual(me.data.user.logins, []);
});

test("只用谷歌注册的账号：不能解除唯一的登录方式；设置密码后得到恢复码；用用户名确认注销", async () => {
  const env = { DB: makeD1(), ...SECRETS };
  const b = browser(env);
  await signIn(b, "google", "g-only");
  await b.post("/api/oauth/register", { username: "gonly", displayName: "只用谷歌" });
  assert.equal((await b.post("/api/oauth/unlink", { provider: "google" })).status, 400);
  assert.equal((await b.post("/api/recover", { username: "gonly", recoveryCode: "", newPassword: "password1" })).status, 401);

  // 第一次设置密码：不需要原密码，发恢复码
  let r = await b.post("/api/password", { newPassword: "password1" });
  assert.equal(r.status, 200);
  assert.match(r.data.recoveryCode, /^[A-Z0-9]{5}(-[A-Z0-9]{5}){3}$/);
  assert.equal(r.data.user.hasPassword, true);
  // 之后改密码就需要原密码了
  assert.equal((await b.post("/api/password", { newPassword: "password2" })).status, 401);
  assert.equal((await browser(env).post("/api/login", { username: "gonly", password: "password1" })).status, 200);
  // 现在可以解除谷歌绑定
  assert.equal((await b.post("/api/oauth/unlink", { provider: "google" })).status, 200);

  // 另一个只用谷歌的账号：用用户名确认注销，绑定记录一起删除
  const c = browser(env);
  await signIn(c, "google", "g-del");
  await c.post("/api/oauth/register", { username: "todelete", displayName: "要注销" });
  assert.equal((await c.post("/api/delete-account", { confirm: "wrong" })).status, 401);
  assert.equal((await c.post("/api/delete-account", { confirm: "ToDelete" })).status, 200);
  assert.equal(env.DB.raw.prepare("SELECT count(*) n FROM users WHERE username = 'todelete'").get().n, 0);
  assert.equal(env.DB.raw.prepare("SELECT count(*) n FROM oauth_links").get().n, 0);
  // 注销后同一个谷歌账号可以重新注册
  const { location } = await signIn(browser(env), "google", "g-del");
  assert.equal(location.searchParams.get("oauth"), "new");
});
