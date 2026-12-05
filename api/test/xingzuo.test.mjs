// 星座测试：AI 和 GitHub 都是假的
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeD1, client } from "./helpers.mjs";

const repo = new Map();
const blobs = new Map();
let commits = 0;
let pendingTree = [];
let failNext = false;
const sha = (bytes) => "b" + Buffer.from(bytes).toString("hex").slice(0, 16) + bytes.length;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const p = u.pathname.replace("/repos/dao10-org/site", "");
  const body = init.body ? JSON.parse(init.body) : null;
  const ok = (x, s = 200) => new Response(JSON.stringify(x), { status: s });
  if (p.startsWith("/contents/")) {
    const path = decodeURI(p.slice(10));
    if (!repo.has(path)) return new Response("{}", { status: 404 });
    return ok({ sha: sha(repo.get(path)), content: Buffer.from(repo.get(path)).toString("base64") });
  }
  if (p === "/git/blobs") {
    if (failNext) { failNext = false; return new Response("{}", { status: 500 }); }
    const bytes = Buffer.from(body.content, "base64");
    blobs.set(sha(bytes), bytes);
    return ok({ sha: sha(bytes) }, 201);
  }
  if (p === "/git/ref/heads/main") return ok({ object: { sha: "c" + commits } });
  if (p.startsWith("/git/commits/")) return ok({ tree: { sha: "t" } });
  if (p === "/git/trees") { pendingTree = body.tree; return ok({ sha: "t2" }, 201); }
  if (p === "/git/commits") return ok({ sha: "c" + (commits + 1) }, 201);
  if (p === "/git/refs/heads/main") {
    for (const e of pendingTree) e.sha === null ? repo.delete(e.path) : repo.set(e.path, blobs.get(e.sha));
    commits++;
    return ok({});
  }
  throw new Error("未模拟的请求 " + p);
};

const AI = { run: async (m, { messages }) => ({
  response: messages[1].content.includes("驱逐") ? '{"decision":"reject","reason":"号召驱逐群体"}' : '{"decision":"publish","reason":"未违反"}',
}) };

async function setup() {
  repo.clear(); blobs.clear(); commits = 0;
  const env = { DB: makeD1(), AI, GITHUB_TOKEN: "t" };
  const a = client(env), b = client(env), boss = client(env);
  await a("/api/register", { username: "alice", password: "password1", displayName: "甲" });
  await b("/api/register", { username: "bob", password: "password1", displayName: "乙" });
  await boss("/api/register", { username: "boss", password: "password1", displayName: "平台" });
  env.DB.raw.prepare("UPDATE users SET role = 'admin' WHERE username = 'boss'").run();
  return { env, a, b, boss };
}

const STAR = { form: "online", languages: ["English"], intro: "每周日晚上线上小聚。", contacts: [{ label: "邮箱", value: "s@example.org" }], agree: true };
const CZ = { name: "黑海", intro: "黑海沿岸几个道星常常往来，一起办活动。", agree: true };
const file = (code) => {
  const b = repo.get(`src/_xingzuo/${code}.json`);
  return b ? JSON.parse(Buffer.from(b).toString()) : null;
};

// 甲登记 S-0001、S-0002，乙登记 S-0003，丙（平台）不登记
async function world() {
  const w = await setup();
  await w.a("/api/daoxing", { ...STAR, name: "甲一星" });
  await w.a("/api/daoxing", { ...STAR, name: "甲二星" });
  await w.b("/api/daoxing", { ...STAR, name: "乙星" });
  return w;
}

test("发起星座：编号 C-0001，发起的道星是第一个成员；只能用自己的道星发起", async () => {
  const { a, b } = await world();
  assert.equal((await b("/api/xingzuo/create", { ...CZ, star: "S-0001" })).status, 403);
  const r = await a("/api/xingzuo/create", { ...CZ, star: "S-0001" });
  assert.equal(r.data.code, "C-0001", JSON.stringify(r.data));
  const f = file("C-0001");
  assert.equal(f.founder, "S-0001");
  assert.deepEqual(f.members.map((m) => m.star), ["S-0001"]);
  assert.deepEqual(f.links, []);
  assert.equal((await a("/api/xingzuo/create", { ...CZ, intro: "我们要把外地人驱逐出去。", star: "S-0001" })).data.status, "rejected");
});

test("申请加入：任何一个成员道星同意即可；邀请加入：对方同意", async () => {
  const { a, b } = await world();
  await a("/api/xingzuo/create", { ...CZ, star: "S-0001" });
  let r = await b("/api/xingzuo/request", { code: "C-0001", kind: "join", from: "S-0003" });
  assert.equal(r.data.status, "pending");
  assert.equal((await b("/api/xingzuo/respond", { id: r.data.id, accept: true })).status, 403, "不能自己批准自己");
  const mineA = await a("/api/xingzuo/mine");
  assert.equal(mineA.data.requests.length, 1);
  assert.equal(mineA.data.requests[0].outgoing, false);
  assert.equal((await a("/api/xingzuo/respond", { id: r.data.id, accept: true })).data.status, "joined");
  assert.deepEqual(file("C-0001").members.map((m) => m.star), ["S-0001", "S-0003"]);

  // 乙（成员）邀请甲的第二颗星，甲同意
  r = await b("/api/xingzuo/request", { code: "C-0001", kind: "invite", from: "S-0003", to: "S-0002" });
  assert.equal((await b("/api/xingzuo/respond", { id: r.data.id, accept: true })).status, 403);
  assert.equal((await a("/api/xingzuo/respond", { id: r.data.id, accept: true })).data.status, "joined");
  assert.equal(file("C-0001").members.length, 3);
});

test("连线要双方确认，可以单方断开；反向请求直接成立；不在星座里不能连", async () => {
  const { a, b } = await world();
  await a("/api/xingzuo/create", { ...CZ, star: "S-0001" });
  assert.equal((await a("/api/xingzuo/request", { code: "C-0001", kind: "link", from: "S-0001", to: "S-0003" })).status, 400);
  let r = await b("/api/xingzuo/request", { code: "C-0001", kind: "join", from: "S-0003" });
  await a("/api/xingzuo/respond", { id: r.data.id, accept: true });

  r = await a("/api/xingzuo/request", { code: "C-0001", kind: "link", from: "S-0001", to: "S-0003" });
  assert.equal(r.data.status, "pending");
  assert.deepEqual(file("C-0001").links, []);
  const again = await b("/api/xingzuo/request", { code: "C-0001", kind: "link", from: "S-0003", to: "S-0001" });
  assert.equal(again.data.status, "linked");
  assert.deepEqual(file("C-0001").links, [["S-0001", "S-0003"]]);
  assert.equal((await a("/api/xingzuo/request", { code: "C-0001", kind: "link", from: "S-0001", to: "S-0003" })).status, 400);

  assert.equal((await b("/api/xingzuo/unlink", { code: "C-0001", a: "S-0003", b: "S-0001" })).data.ok, true);
  assert.deepEqual(file("C-0001").links, []);
});

test("拒绝和撤销；不相关的人不能处理", async () => {
  const { env, a, b } = await world();
  await a("/api/xingzuo/create", { ...CZ, star: "S-0001" });
  const c = client(env);
  await c("/api/register", { username: "carol", password: "password1", displayName: "丙" });
  let r = await b("/api/xingzuo/request", { code: "C-0001", kind: "join", from: "S-0003" });
  assert.equal((await c("/api/xingzuo/respond", { id: r.data.id, accept: false })).status, 403);
  assert.equal((await b("/api/xingzuo/respond", { id: r.data.id, accept: false })).data.status, "declined", "申请人可以撤销");
  assert.equal((await a("/api/xingzuo/respond", { id: r.data.id, accept: true })).status, 404);
  r = await b("/api/xingzuo/request", { code: "C-0001", kind: "join", from: "S-0003" });
  assert.equal((await a("/api/xingzuo/respond", { id: r.data.id, accept: false })).data.status, "declined");
  assert.equal(file("C-0001").members.length, 1);
});

test("修改名称：发起的道星；它离开后任何成员都可以；全部离开就解散", async () => {
  const { a, b } = await world();
  await a("/api/xingzuo/create", { ...CZ, star: "S-0001" });
  const r = await b("/api/xingzuo/request", { code: "C-0001", kind: "join", from: "S-0003" });
  await a("/api/xingzuo/respond", { id: r.data.id, accept: true });
  await a("/api/xingzuo/request", { code: "C-0001", kind: "link", from: "S-0001", to: "S-0003" });
  await b("/api/xingzuo/request", { code: "C-0001", kind: "link", from: "S-0003", to: "S-0001" });

  assert.equal((await b("/api/xingzuo/edit", { code: "C-0001", name: "乙改的", intro: CZ.intro })).status, 403);
  assert.equal((await a("/api/xingzuo/edit", { code: "C-0001", name: "黑海星座", intro: CZ.intro })).data.status, "saved");
  assert.equal(file("C-0001").name, "黑海星座");

  assert.equal((await a("/api/xingzuo/leave", { code: "C-0001", star: "S-0001" })).data.ok, true);
  assert.deepEqual(file("C-0001").links, [], "离开时它的线一并去掉");
  assert.equal(file("C-0001").founder, "S-0001", "发起记录保留");
  assert.equal((await b("/api/xingzuo/edit", { code: "C-0001", name: "乙改的", intro: CZ.intro })).data.status, "saved");

  assert.equal((await b("/api/xingzuo/leave", { code: "C-0001", star: "S-0003" })).data.ok, true);
  assert.equal(file("C-0001"), null);
  assert.equal((await a("/api/xingzuo/request", { code: "C-0001", kind: "join", from: "S-0001" })).status, 404);
  assert.equal((await a("/api/xingzuo/create", { ...CZ, star: "S-0001" })).data.code, "C-0002", "编号不重复使用");
});

test("道星撤回后，随之离开所有星座", async () => {
  const { a, b } = await world();
  await a("/api/xingzuo/create", { ...CZ, star: "S-0001" });
  const r = await b("/api/xingzuo/request", { code: "C-0001", kind: "join", from: "S-0003" });
  await a("/api/xingzuo/respond", { id: r.data.id, accept: true });
  await b("/api/daoxing/action", { code: "S-0003", action: "withdraw" });
  assert.deepEqual(file("C-0001").members.map((m) => m.star), ["S-0001"]);
  await a("/api/daoxing/action", { code: "S-0001", action: "withdraw" });
  assert.equal(file("C-0001"), null);
});

test("我的星座：列出我的道星、所在星座和请求；平台管理员可以移除星座", async () => {
  const { a, b, boss } = await world();
  await a("/api/xingzuo/create", { ...CZ, star: "S-0002" });
  await b("/api/xingzuo/request", { code: "C-0001", kind: "join", from: "S-0003" });
  const m = (await a("/api/xingzuo/mine")).data;
  assert.deepEqual(m.stars.map((s) => s.code), ["S-0001", "S-0002"]);
  assert.deepEqual(m.memberships, [{ code: "C-0001", name: "黑海", star: "S-0002", founder: true }]);
  assert.equal(m.requests[0].fromName, "乙星");
  const mb = (await b("/api/xingzuo/mine")).data;
  assert.equal(mb.requests[0].outgoing, true);

  assert.equal((await a("/api/xingzuo/remove", { code: "C-0001" })).status, 403);
  assert.equal((await boss("/api/xingzuo/remove", { code: "C-0001" })).data.ok, true);
  assert.equal(file("C-0001"), null);
});
