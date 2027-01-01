// 道星登记测试：AI 和 GitHub 都是假的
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

const STAR = {
  name: "敖德萨一星", form: "both", country: "乌克兰", city: "敖德萨", languages: ["English", "中文"],
  intro: "每周日晚上线上小聚，每月一次在公园散步。",
  contacts: [{ label: "邮箱", value: "star@example.org" }, { label: "Telegram", value: "" }], agree: true,
};
const entry = (code) => JSON.parse(Buffer.from(repo.get(`src/_daoxing/${code}.json`)).toString());

test("登录才能登记；编号按顺序 S-0001、S-0002；页面不记登记人", async () => {
  const { env, a, b } = await setup();
  assert.equal((await client(env)("/api/daoxing", STAR)).status, 401);

  let r = await a("/api/daoxing", STAR);
  assert.equal(r.data.status, "listed", JSON.stringify(r.data));
  assert.equal(r.data.code, "S-0001");
  const e = entry("S-0001");
  assert.equal(e.name, "敖德萨一星");
  assert.deepEqual(e.contacts, [{ label: "邮箱", value: "star@example.org" }], "空的联系方式去掉");
  assert.equal(e.open, true);
  assert.equal(e.visit, false, "没有勾选，就不标“欢迎来交流”");
  assert.equal(e.by, undefined);
  assert.ok(!JSON.stringify(e).includes("甲"));

  r = await b("/api/daoxing", { ...STAR, name: "线上星", form: "online", country: "" });
  assert.equal(r.data.code, "S-0002");
  assert.equal(entry("S-0002").country, "");
});

test("校验：线下要写国家、至少一种语言和联系方式、须知要勾选", async () => {
  const { a } = await setup();
  assert.equal((await a("/api/daoxing", { ...STAR, country: "" })).status, 400);
  assert.equal((await a("/api/daoxing", { ...STAR, languages: [] })).status, 400);
  assert.equal((await a("/api/daoxing", { ...STAR, contacts: [] })).status, 400);
  assert.equal((await a("/api/daoxing", { ...STAR, form: "temple" })).status, 400);
  assert.equal((await a("/api/daoxing", { ...STAR, agree: false })).status, 400);
  assert.equal((await a("/api/daoxing", { ...STAR, xingzuo: "C-0099" })).status, 404, "星座不存在：不登记");
  assert.equal((await a("/api/daoxing", { ...STAR, contacts: [{ label: "网站", value: "javascript:alert(1)" }] })).status, 400);
  assert.equal(commits, 0);
});

test("AI 不通过就不保存，也不占编号", async () => {
  const { a } = await setup();
  let r = await a("/api/daoxing", { ...STAR, intro: "我们要把外地人驱逐出去。" });
  assert.equal(r.data.status, "rejected");
  assert.equal(commits, 0);
  r = await a("/api/daoxing", STAR);
  assert.equal(r.data.code, "S-0001");
});

test("提交失败时编号跳过，不重复使用", async () => {
  const { a } = await setup();
  failNext = true;
  assert.equal((await a("/api/daoxing", STAR)).status, 502);
  const r = await a("/api/daoxing", STAR);
  assert.equal(r.data.code, "S-0002");
  assert.equal((await a("/api/daoxing/mine")).data.items.length, 1);
});

test("修改：只有登记人和平台管理员；保留登记日期", async () => {
  const { a, b, boss } = await setup();
  await a("/api/daoxing", STAR);
  assert.equal((await b("/api/daoxing", { ...STAR, code: "S-0001", name: "抢来的" })).status, 403);
  let r = await a("/api/daoxing", { ...STAR, code: "S-0001", open: false, visit: true });
  assert.equal(r.data.status, "saved");
  assert.equal(entry("S-0001").open, false);
  assert.equal(entry("S-0001").visit, true, "满员的道星也可以欢迎来交流");
  assert.equal(entry("S-0001").registered, entry("S-0001").updated);
  r = await boss("/api/daoxing", { ...STAR, code: "S-0001", name: "改名" });
  assert.equal(r.data.status, "saved");
  assert.equal(entry("S-0001").name, "改名");
  assert.equal((await a("/api/daoxing", { ...STAR, code: "S-9999" })).status, 404);
});

test("我的道星；撤回后文件删除、编号不再使用；平台管理员可以移除", async () => {
  const { a, b, boss } = await setup();
  await a("/api/daoxing", STAR);
  await b("/api/daoxing", { ...STAR, name: "第二颗" });
  let mine = await a("/api/daoxing/mine");
  assert.deepEqual(mine.data.items.map((x) => x.code), ["S-0001"]);
  const all = await boss("/api/daoxing/mine");
  assert.equal(all.data.admin, true);
  assert.equal(all.data.items.length, 2);
  assert.equal(all.data.items[0].mine, false);

  assert.equal((await b("/api/daoxing/action", { code: "S-0001", action: "withdraw" })).status, 403);
  assert.equal((await a("/api/daoxing/action", { code: "S-0002", action: "remove" })).status, 403);
  assert.equal((await a("/api/daoxing/action", { code: "S-0001", action: "withdraw" })).data.ok, true);
  assert.ok(!repo.has("src/_daoxing/S-0001.json"));
  assert.equal((await a("/api/daoxing", { ...STAR, code: "S-0001" })).status, 404);

  assert.equal((await boss("/api/daoxing/action", { code: "S-0002", action: "remove" })).data.ok, true);
  assert.ok(!repo.has("src/_daoxing/S-0002.json"));

  const r = await a("/api/daoxing", STAR);
  assert.equal(r.data.code, "S-0003");
});

test("每天最多登记 3 个", async () => {
  const { a } = await setup();
  for (let i = 0; i < 3; i++) assert.equal((await a("/api/daoxing", { ...STAR, name: "星" + i })).data.status, "listed");
  assert.equal((await a("/api/daoxing", STAR)).status, 429);
});

test("注销账号后，道星保留，登记人一栏清空", async () => {
  const { env, a } = await setup();
  await a("/api/daoxing", STAR);
  await a("/api/delete-account", { password: "password1" });
  assert.ok(repo.has("src/_daoxing/S-0001.json"));
  assert.equal(env.DB.raw.prepare("SELECT user_id FROM daoxing").get().user_id, null);
});

test("不再记录“参考哪个道场”：道星都是共生之道的道星", async () => {
  const { a } = await setup();
  await a("/api/daoxing", { ...STAR, dojos: ["gongsheng", "other"] });
  assert.equal(entry("S-0001").dojos, undefined);
});

test("登记时可以顺便申请加入一个星座，要星座里的道星同意", async () => {
  const { env, a, b } = await setup();
  await a("/api/daoxing", STAR);
  const c = await a("/api/xingzuo/create", { star: "S-0001", name: "敖德萨星座", intro: "敖德萨的几个道星常常往来。", agree: true });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const r = await b("/api/daoxing", { ...STAR, name: "第二星", xingzuo: "C-0001" });
  assert.equal(r.data.code, "S-0002");
  assert.deepEqual(r.data.xingzuo, { code: "C-0001", status: "pending" });
  const req = env.DB.raw.prepare("SELECT kind, from_star, to_star FROM xingzuo_requests").all();
  assert.deepEqual(req.map((x) => ({ ...x })), [{ kind: "join", from_star: 2, to_star: null }]);
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM xingzuo_members WHERE star = 2").get().n, 0, "还没加入");
  // 修改时不处理星座
  await b("/api/daoxing", { ...STAR, code: "S-0002", name: "第二星", xingzuo: "C-0001" });
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM xingzuo_requests").get().n, 1);
});

test("人数：登记人 + 平台上的成员；不足三人是“筹备中”", async () => {
  const { env, a, b, boss } = await setup();
  await a("/api/daoxing", STAR);
  let s = (await client(env)("/api/daoxing/status")).data;
  assert.equal(s.min, 3);
  assert.deepEqual(s.stars["S-0001"], { members: 1, forming: true });
  for (const [who, name] of [[b, "bob"], [boss, "boss"]]) {
    await who("/api/join", { kind: "star", target: "S-0001" });
    await a("/api/join/respond", { kind: "star", target: "S-0001", username: name, accept: true });
  }
  s = (await client(env)("/api/daoxing/status")).data;
  assert.deepEqual(s.stars["S-0001"], { members: 3, forming: false });
  assert.ok(!JSON.stringify(s).includes("bob"), "不公开名单");
});
