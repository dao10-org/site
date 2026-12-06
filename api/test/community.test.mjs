// 关注、加入、公告、通知、订阅源、浏览器推送
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { makeD1, client } from "./helpers.mjs";
import worker from "../src/index.js";
import { encryptPayload } from "../src/push.js";

const ORIGIN = "https://dao10.org";
const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

const AI = { run: async (m, { messages }) => ({
  response: messages[1].content.includes("驱逐") ? '{"decision":"reject","reason":"号召驱逐群体"}' : '{"decision":"publish","reason":"未违反"}',
}) };

// 网站上的 /zh/updates.json
let site = { dojos: { gongsheng: "共生之道", other: "别的道场" }, posts: [] };
// 推送服务：记下收到的推送
let pushes = [];
function fakeNet() {
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith(ORIGIN + "/zh/updates.json")) return new Response(JSON.stringify(site));
    if (u.startsWith("https://fcm.googleapis.com/")) {
      pushes.push({ url: u, headers: init.headers, body: new Uint8Array(init.body) });
      return new Response("", { status: u.includes("gone") ? 410 : 201 });
    }
    throw new Error("未模拟的请求 " + u);
  };
}

async function setup() {
  site = { dojos: { gongsheng: "共生之道", other: "别的道场" }, posts: [{ u: "/zh/library/old/", t: "旧文章", s: "gongsheng", d: "2026-11-01T00:00:00Z" }] };
  pushes = [];
  fakeNet();
  const env = { DB: makeD1(), AI };
  await cron(env); // 第一次同步：记下已有文章，不发通知
  const admin = client(env), alice = client(env), bob = client(env);
  await admin("/api/register", { username: "master", password: "password1", displayName: "道长" });
  await alice("/api/register", { username: "alice", password: "password1", displayName: "阿丽" });
  await bob("/api/register", { username: "bob", password: "password1", displayName: "小波" });
  const id = (n) => env.DB.raw.prepare("SELECT id FROM users WHERE username = ?").get(n).id;
  env.DB.raw.prepare("INSERT INTO dojo_admins (dojo_slug, user_id, role) VALUES ('gongsheng', ?, 'admin')").run(id("master"));
  return { env, admin, alice, bob, id };
}
// 定时任务：等 waitUntil 里的工作全部做完
async function cron(env) {
  const jobs = [];
  await worker.scheduled({}, env, { waitUntil: (p) => jobs.push(p) });
  await Promise.all(jobs);
}

test("关注：只有本人看得到，道场只看到人数；不能关注不存在的道场", async () => {
  const { env, admin, alice, bob } = await setup();
  assert.deepEqual((await alice("/api/me")).data.user.follows, []);
  assert.equal((await alice("/api/follow", { slug: "gongsheng" })).status, 200);
  await bob("/api/follow/many", { slugs: ["gongsheng", "other"] });
  assert.deepEqual((await alice("/api/me")).data.user.follows, ["gongsheng"]);
  assert.deepEqual((await bob("/api/me")).data.user.follows.sort(), ["gongsheng", "other"]);
  assert.equal((await alice("/api/follow", { slug: "nope" })).status, 404);
  // 道场管理员只看到人数
  globalThis.fetch = async (u) => (String(u).includes("api.github.com") ? new Response("null", { status: 404 }) : realFetch(u));
  const env2 = { ...env, GITHUB_TOKEN: "t" };
  const d = await worker.fetch(new Request(ORIGIN + "/api/dojo?slug=gongsheng", { headers: { Cookie: await cookieOf(admin) } }), env2);
  const data = await d.json();
  assert.equal(data.followers, 2);
  assert.ok(!JSON.stringify(data).includes("alice"), "不暴露关注者是谁");
  // 取消关注
  await alice("/api/follow", { slug: "gongsheng", on: false });
  assert.deepEqual((await alice("/api/me")).data.user.follows, []);
});

// helpers 的 client 不暴露 Cookie，这里重新登录一次拿到
async function cookieOf(c) {
  const r = await c("/api/login", { username: "master", password: "password1" });
  return r.setCookie.split(";")[0];
}

test("加入道场：申请 → 管理员收到提醒 → 同意后成为成员、可以退出；拒绝也通知申请人", async () => {
  const { env, admin, alice, bob } = await setup();
  assert.equal((await alice("/api/join", { kind: "dojo", target: "gongsheng", note: "想一起修习" })).status, 200);
  assert.deepEqual((await alice("/api/me")).data.user.pending, [{ kind: "dojo", target: "gongsheng" }]);
  let me = (await admin("/api/me")).data.user;
  assert.equal(me.toHandle, 1);
  let n = (await admin("/api/notifications")).data.items;
  assert.match(n[0].title, /阿丽 申请加入「共生之道」/);
  // 别人不能替道场处理
  assert.equal((await bob("/api/join/respond", { kind: "dojo", target: "gongsheng", username: "alice", accept: true })).status, 403);
  assert.equal((await admin("/api/join/respond", { kind: "dojo", target: "gongsheng", username: "alice", accept: true })).status, 200);
  me = (await alice("/api/me")).data.user;
  assert.deepEqual(me.memberOf, ["gongsheng"]);
  assert.deepEqual(me.pending, []);
  assert.match((await alice("/api/notifications")).data.items[0].title, /你已加入「共生之道」/);
  assert.equal((await alice("/api/join", { kind: "dojo", target: "gongsheng" })).status, 409);
  // 退出
  assert.equal((await alice("/api/join/leave", { kind: "dojo", target: "gongsheng" })).status, 200);
  assert.deepEqual((await alice("/api/me")).data.user.memberOf, []);
  // 管理员不能用“退出”离开
  assert.equal((await admin("/api/join/leave", { kind: "dojo", target: "gongsheng" })).status, 400);
  // 拒绝
  await bob("/api/join", { kind: "dojo", target: "gongsheng" });
  await admin("/api/join/respond", { kind: "dojo", target: "gongsheng", username: "bob", accept: false });
  assert.deepEqual((await bob("/api/me")).data.user.memberOf, []);
  assert.match((await bob("/api/notifications")).data.items[0].title, /没有通过/);
  // 取消申请
  await bob("/api/join", { kind: "dojo", target: "gongsheng" });
  await bob("/api/join/cancel", { kind: "dojo", target: "gongsheng" });
  assert.equal((await admin("/api/me")).data.user.toHandle, 0);
});

test("加入道星：登记人处理申请、移出成员；道星撤回后成员关系清掉", async () => {
  const { env, alice, bob, id } = await setup();
  env.DB.raw.prepare("INSERT INTO daoxing (seq, user_id, name, created_at) VALUES (1, ?, '敖德萨共生星', '2026-12-01')").run(id("alice"));
  assert.equal((await alice("/api/join", { kind: "star", target: "S-0001" })).status, 409, "登记人本来就是成员");
  assert.equal((await bob("/api/join", { kind: "star", target: "S-0001", note: "我也在敖德萨" })).status, 200);
  assert.deepEqual((await bob("/api/me")).data.user.pending, [{ kind: "star", target: "S-0001" }]);
  let mine = (await alice("/api/daoxing/mine")).data;
  assert.equal(mine.stars["S-0001"].requests[0].username, "bob");
  assert.equal(mine.stars["S-0001"].requests[0].note, "我也在敖德萨");
  assert.equal((await alice("/api/join/respond", { kind: "star", target: "S-0001", username: "bob", accept: true })).status, 200);
  assert.deepEqual((await bob("/api/me")).data.user.stars, [{ code: "S-0001", name: "敖德萨共生星" }]);
  assert.deepEqual((await bob("/api/daoxing/mine")).data.joined, ["S-0001"]);
  mine = (await alice("/api/daoxing/mine")).data;
  assert.equal(mine.stars["S-0001"].members[0].username, "bob");
  // 不是登记人不能处理
  assert.equal((await bob("/api/join/remove", { target: "S-0001", username: "bob" })).status, 403);
  await alice("/api/join/remove", { target: "S-0001", username: "bob" });
  assert.deepEqual((await bob("/api/me")).data.user.stars, []);
  // 再加入，然后道星撤回
  await bob("/api/join", { kind: "star", target: "S-0001" });
  await alice("/api/join/respond", { kind: "star", target: "S-0001", username: "bob", accept: true });
  env.DB.raw.prepare("UPDATE daoxing SET status = 'withdrawn' WHERE seq = 1").run();
  assert.deepEqual((await bob("/api/me")).data.user.stars, [], "撤回的道星不再显示");
  assert.equal((await bob("/api/join", { kind: "star", target: "S-0001" })).status, 404);
});

test("公告：管理员发布（AI 审核），关注者和成员收到；只给成员的不公开；订阅源只含公开内容", async () => {
  const { env, admin, alice, bob } = await setup();
  await alice("/api/follow", { slug: "gongsheng" });
  await bob("/api/join", { kind: "dojo", target: "gongsheng" });
  await admin("/api/join/respond", { kind: "dojo", target: "gongsheng", username: "bob", accept: true });
  // 只有管理员能发
  assert.equal((await alice("/api/notice", { slug: "gongsheng", title: "周六聚会", body: "x" })).status, 403);
  let r = await admin("/api/notice", { slug: "gongsheng", title: "本周六咖啡馆聚会", body: "下午三点，老地方" });
  assert.equal(r.data.status, "published");
  r = await admin("/api/notice", { slug: "gongsheng", title: "成员内部通知", body: "只给成员", audience: "members" });
  assert.equal((await admin("/api/notice", { slug: "gongsheng", title: "号召", body: "驱逐某群体" })).data.status, "rejected");

  // 关注者：只看到公开公告；成员：两条都看到
  let a = (await alice("/api/notifications")).data.items.filter((i) => i.kind === "notice");
  assert.deepEqual(a.map((i) => i.title), ["本周六咖啡馆聚会"]);
  assert.equal(a[0].dojoName, "共生之道");
  let b = (await bob("/api/notifications")).data.items.filter((i) => i.kind === "notice");
  assert.equal(b.length, 2);
  // 未读数，看过后归零
  assert.equal((await alice("/api/me")).data.user.unread, 1);
  await alice("/api/notifications/seen", {});
  assert.equal((await alice("/api/me")).data.user.unread, 0);

  // 道场页面上的公开公告（不需要登录）
  const pub = await (await worker.fetch(new Request(ORIGIN + "/api/notices?d=gongsheng"), env)).json();
  assert.deepEqual(pub.items.map((i) => i.title), ["本周六咖啡馆聚会"]);
  // 订阅源
  const xml = await (await worker.fetch(new Request(ORIGIN + "/api/feed/gongsheng.xml"), env)).text();
  assert.match(xml, /<feed xmlns="http:\/\/www.w3.org\/2005\/Atom">/);
  assert.match(xml, /【公告】本周六咖啡馆聚会/);
  assert.match(xml, /旧文章/);
  assert.ok(!xml.includes("成员内部通知"), "只给成员的公告不进订阅源");
  assert.equal((await worker.fetch(new Request(ORIGIN + "/api/feed/nope.xml"), env)).status, 404);
  // 删除公告
  const id = env.DB.raw.prepare("SELECT id FROM feed WHERE title = '本周六咖啡馆聚会'").get().id;
  await admin("/api/notice/delete", { slug: "gongsheng", id });
  assert.equal((await (await worker.fetch(new Request(ORIGIN + "/api/notices?d=gongsheng"), env)).json()).items.length, 0);
});

test("新文章：定时任务发现后通知关注者；第一次同步不通知；平台文章（没有道场）不算；关注前一周以前的不列出", async () => {
  const { env, alice, bob } = await setup();
  await alice("/api/follow", { slug: "gongsheng" });
  assert.equal((await alice("/api/notifications")).data.items.length, 0, "关注前一周以前的旧文章不列出");
  assert.equal((await alice("/api/me")).data.user.unread, 0, "关注之前的文章不算未读");
  site.posts.unshift({ u: "/zh/library/new/", t: "星座不建庙", s: "gongsheng", d: "2026-12-06T12:00:00Z" });
  site.posts.unshift({ u: "/zh/library/platform/", t: "平台文章", s: "", d: "2026-12-06T12:00:00Z" });
  await cron(env);
  await cron(env); // 再跑一次不重复
  const items = (await alice("/api/notifications")).data.items.filter((i) => i.kind === "post");
  assert.deepEqual(items.map((i) => i.title), ["星座不建庙"]);
  assert.equal(items[0].url, "/zh/library/new/");
  assert.equal((await alice("/api/me")).data.user.unread, 1);
  assert.equal((await bob("/api/notifications")).data.items.length, 0, "没关注的人收不到");
});

// ---------------- 浏览器推送 ----------------
// 模拟浏览器：生成接收方密钥，按 RFC 8291 解密（用 Node 自带的加密库，和后台用的 Web Crypto 互相独立）
function browserKeys() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, p256dh: ecdh.getPublicKey().toString("base64url"), authB64: auth.toString("base64url") };
}
function decrypt(k, body) {
  const buf = Buffer.from(body);
  const salt = buf.subarray(0, 16);
  const rs = buf.readUInt32BE(16);
  const idlen = buf[20];
  const asPublic = buf.subarray(21, 21 + idlen);
  const cipher = buf.subarray(21 + idlen);
  assert.equal(rs, 4096);
  const shared = k.ecdh.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), k.ecdh.getPublicKey(), asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", shared, k.auth, info, 32));
  const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  assert.equal(plain[plain.length - 1], 2, "最后一段的分隔符");
  return JSON.parse(plain.subarray(0, plain.length - 1).toString("utf8"));
}

test("推送加密（RFC 8291）能被独立实现解开", async () => {
  const k = browserKeys();
  const body = await encryptPayload(k.p256dh, k.authB64, JSON.stringify({ t: "共生之道", b: "你好" }));
  assert.deepEqual(decrypt(k, body), { t: "共生之道", b: "你好" });
});

test("推送：订阅、只允许正规推送服务、公告和新文章推给关注者、VAPID 签名可验证、失效的订阅自动删除", async () => {
  const { env, admin, alice, bob } = await setup();
  const key = (await alice("/api/push/key")).data.key;
  assert.equal(Buffer.from(key, "base64url").length, 65);
  const k = browserKeys();
  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/alice1", keys: { p256dh: k.p256dh, auth: k.authB64 } };
  assert.equal((await alice("/api/push/subscribe", { ...sub, endpoint: "https://evil.example/x" })).status, 400, "不是推送服务的地址");
  assert.equal((await alice("/api/push/subscribe", { ...sub, endpoint: "http://fcm.googleapis.com/x" })).status, 400);
  assert.equal((await alice("/api/push/subscribe", sub)).status, 200);
  // 测试推送
  assert.equal((await alice("/api/push/test", { endpoint: sub.endpoint })).status, 200);
  assert.equal(pushes.length, 1);
  assert.match(decrypt(k, pushes[0].body).b, /推送已开启/);
  // VAPID：签名能用公钥验证，受众是推送服务
  const auth = pushes[0].headers.Authorization;
  const [, jwt, k2] = auth.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k2, key);
  const [h, p, s] = jwt.split(".");
  assert.equal(JSON.parse(Buffer.from(p, "base64url")).aud, "https://fcm.googleapis.com");
  const pubKey = crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: Buffer.from(key, "base64url").subarray(1, 33).toString("base64url"), y: Buffer.from(key, "base64url").subarray(33).toString("base64url") }, format: "jwk" });
  assert.ok(crypto.verify("sha256", Buffer.from(`${h}.${p}`), { key: pubKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")));
  assert.equal(pushes[0].headers["Content-Encoding"], "aes128gcm");

  // 关注后：公告推送
  pushes = [];
  await alice("/api/follow", { slug: "gongsheng" });
  await admin("/api/notice", { slug: "gongsheng", title: "本周六咖啡馆聚会", body: "下午三点" });
  assert.equal(pushes.length, 1);
  const msg = decrypt(k, pushes[0].body);
  assert.equal(msg.t, "共生之道");
  assert.equal(msg.b, "本周六咖啡馆聚会");
  assert.match(msg.u, /^\/zh\/dojos\/gongsheng\/#notice-/);
  // 新文章推送（定时任务）
  pushes = [];
  site.posts.unshift({ u: "/zh/library/new/", t: "星座不建庙", s: "gongsheng", d: "2026-12-06T12:00:00Z" });
  await cron(env);
  assert.equal(pushes.length, 1);
  assert.equal(decrypt(k, pushes[0].body).b, "新文章：星座不建庙");
  // 推送服务说订阅已失效（410）：自动删除
  const k3 = browserKeys();
  await bob("/api/follow", { slug: "gongsheng" });
  await bob("/api/push/subscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/gone", keys: { p256dh: k3.p256dh, auth: k3.authB64 } });
  site.posts.unshift({ u: "/zh/library/new2/", t: "又一篇", s: "gongsheng", d: "2026-12-06T13:00:00Z" });
  await cron(env);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM push_subs WHERE endpoint LIKE '%gone'").get().n, 0);
  // 取消订阅
  await alice("/api/push/unsubscribe", { endpoint: sub.endpoint });
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM push_subs").get().n, 0);
});

test("注销账号：关注、申请、成员、推送、提醒全部删除", async () => {
  const { env, alice, id } = await setup();
  const k = browserKeys();
  await alice("/api/follow", { slug: "gongsheng" });
  await alice("/api/join", { kind: "dojo", target: "gongsheng" });
  await alice("/api/push/subscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: { p256dh: k.p256dh, auth: k.authB64 } });
  const uid = id("alice");
  assert.equal((await alice("/api/delete-account", { password: "password1" })).status, 200);
  for (const t of ["follows", "join_requests", "star_members", "push_subs", "push_queue", "user_notes"])
    assert.equal(env.DB.raw.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`).get(uid).n, 0, t);
});
