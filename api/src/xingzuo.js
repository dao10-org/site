// 星座：几个道星连成的网络（编号 C-0001 起）
//
// - 由一个道星发起（发起人只负责星座的名称和介绍，不管理任何道星）
// - 加入：道星申请，任何一个成员道星同意即可；或者成员道星邀请，对方同意
// - 连线：星座里两颗道星之间的线，要双方确认；任何一方都可以随时断开。线多只是联系多，不是上级
// - 没有连线的道星也可以留在星座里；一个道星可以属于几个星座；可以随时离开
// - 成员全部离开，星座自动解散；编号不再使用
// - 结构以数据库为准，每次变化都把整个星座重新写到仓库 src/_xingzuo/C-0001.json（一次提交）
// - 待确认的请求不公开，只有相关的道星登记人看得到
import { HttpError, json, requireUser, randomId, today } from "./index.js";
import { moderate, countStat } from "./submit.js";
import { githubCommit } from "./dojo.js";
import { codeOf as starCode } from "./daoxing.js";

const DIR = "src/_xingzuo";
const DAILY_NEW = 2; // 每个账号每天最多发起几个星座
const DAILY_EDITS = 5; // 每个星座每天最多改几次名称和介绍
const MAX_PENDING = 50; // 每个星座最多有多少待确认的请求

export const czCode = (seq) => `C-${String(seq).padStart(4, "0")}`;
const czSeq = (code) => {
  const m = String(code || "").match(/^C-(\d{4,6})$/);
  if (!m) throw new HttpError(400, "星座编号不对");
  return Number(m[1]);
};
const starSeq = (code) => {
  const m = String(code || "").match(/^S-(\d{4,6})$/);
  if (!m) throw new HttpError(400, "道星编号不对");
  return Number(m[1]);
};

// ---------------- 读取 ----------------
async function getCz(env, code) {
  const cz = await env.DB.prepare("SELECT * FROM xingzuo WHERE seq = ?").bind(czSeq(code)).first();
  if (!cz || cz.status !== "listed") throw new HttpError(404, "没有找到这个星座");
  return cz;
}
async function getStar(env, seq) {
  const s = await env.DB.prepare("SELECT * FROM daoxing WHERE seq = ?").bind(seq).first();
  if (!s || s.status !== "listed") throw new HttpError(404, `没有找到道星 ${starCode(seq)}`);
  return s;
}
// 当前用户能代表这颗道星吗（登记人；平台管理员也可以）
async function control(env, user, seq) {
  const s = await getStar(env, seq);
  if (s.user_id !== user.id && user.role !== "admin") throw new HttpError(403, `你不是道星 ${starCode(seq)} 的登记人`);
  return s;
}
const isMember = async (env, cz, star) =>
  !!(await env.DB.prepare("SELECT 1 FROM xingzuo_members WHERE cz = ? AND star = ?").bind(cz, star).first());
const members = async (env, cz) =>
  (await env.DB.prepare("SELECT star, joined_at FROM xingzuo_members WHERE cz = ? ORDER BY joined_at, star").bind(cz).all()).results;
// 当前用户登记的、属于这个星座的道星
async function myMemberStars(env, user, cz) {
  const { results } = await env.DB.prepare(
    "SELECT m.star FROM xingzuo_members m JOIN daoxing d ON d.seq = m.star WHERE m.cz = ? AND d.status = 'listed' AND d.user_id = ?"
  )
    .bind(cz, user.id)
    .all();
  return results.map((r) => r.star);
}

// ---------------- 写到仓库 ----------------
async function publish(env, seq, message) {
  const cz = await env.DB.prepare("SELECT * FROM xingzuo WHERE seq = ?").bind(seq).first();
  const path = `${DIR}/${czCode(seq)}.json`;
  if (cz.status !== "listed") return githubCommit(env, { [path]: null }, message);
  const mem = await members(env, seq);
  const { results: links } = await env.DB.prepare("SELECT a, b FROM xingzuo_links WHERE cz = ? ORDER BY a, b").bind(seq).all();
  const entry = {
    code: czCode(seq),
    name: cz.name,
    intro: cz.intro,
    founder: starCode(cz.founder),
    members: mem.map((m) => ({ star: starCode(m.star), joined: m.joined_at })),
    links: links.map((l) => [starCode(l.a), starCode(l.b)]),
    registered: cz.created_at,
    updated: today(),
  };
  return githubCommit(env, { [path]: JSON.stringify(entry, null, 2) + "\n" }, message);
}

// 道星离开星座：去掉成员、它的线、和它有关的请求；没人了就解散
async function removeMember(env, cz, star) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM xingzuo_members WHERE cz = ? AND star = ?").bind(cz, star),
    env.DB.prepare("DELETE FROM xingzuo_links WHERE cz = ? AND (a = ? OR b = ?)").bind(cz, star, star),
    env.DB.prepare("DELETE FROM xingzuo_requests WHERE cz = ? AND (from_star = ? OR to_star = ?)").bind(cz, star, star),
  ]);
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM xingzuo_members WHERE cz = ?").bind(cz).first();
  if (!n) {
    await env.DB.batch([
      env.DB.prepare("UPDATE xingzuo SET status = 'dissolved' WHERE seq = ?").bind(cz),
      env.DB.prepare("DELETE FROM xingzuo_requests WHERE cz = ?").bind(cz),
    ]);
  }
}

// 道星撤回或被移除时（daoxing.js 调用）：离开所有星座
export async function dropStar(env, star) {
  const { results } = await env.DB.prepare("SELECT cz FROM xingzuo_members WHERE star = ?").bind(star).all();
  for (const { cz } of results) {
    await removeMember(env, cz, star);
    await publish(env, cz, `星座 ${czCode(cz)}：道星 ${starCode(star)} 已撤回，随之离开`);
  }
  await env.DB.prepare("DELETE FROM xingzuo_requests WHERE from_star = ? OR to_star = ?").bind(star, star).run();
}

// ---------------- 发起 ----------------
export async function createXingzuo(request, body, env) {
  if (!env.GITHUB_TOKEN) throw new HttpError(503, "星座功能还在开通中，请稍后再试");
  const user = await requireUser(request, env);
  if (!body.agree) throw new HttpError(400, "请先确认须知");
  const star = starSeq(body.star);
  await control(env, user, star);
  const day = today();
  const { n } = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM xingzuo x JOIN daoxing d ON d.seq = x.founder WHERE d.user_id = ? AND x.created_at = ?"
  )
    .bind(user.id, day)
    .first();
  if (n >= DAILY_NEW) throw new HttpError(429, `每个账号每天最多发起 ${DAILY_NEW} 个星座，请明天再来`);
  const name = text(body.name, "星座名称", 2, 20);
  const intro = text(body.intro, "星座介绍", 10, 500);
  const verdict = await moderate(env, `星座（几个修习小团体之间的联系网络）：${name}`, intro);
  await countStat(env, verdict.ok);
  if (!verdict.ok) return json({ status: "rejected", reason: verdict.reason });

  const ins = await env.DB.prepare("INSERT INTO xingzuo (name, intro, founder, created_at) VALUES (?, ?, ?, ?) RETURNING seq")
    .bind(name, intro, star, day)
    .first();
  await env.DB.prepare("INSERT INTO xingzuo_members (cz, star, joined_at) VALUES (?, ?, ?)").bind(ins.seq, star, day).run();
  try {
    await publish(env, ins.seq, `星座发起：${czCode(ins.seq)} ${name}`);
  } catch (e) {
    await env.DB.batch([
      env.DB.prepare("UPDATE xingzuo SET status = 'removed' WHERE seq = ?").bind(ins.seq),
      env.DB.prepare("DELETE FROM xingzuo_members WHERE cz = ?").bind(ins.seq),
    ]);
    throw e;
  }
  const code = czCode(ins.seq);
  return json({ status: "listed", code, url: `/zh/dojos/gongsheng/xingzuo/${code}/` });
}

// ---------------- 修改名称和介绍 ----------------
// 发起的道星还在星座里时，由它修改；发起的道星离开后，任何一个成员道星都可以修改
export async function editXingzuo(request, body, env) {
  const user = await requireUser(request, env);
  const cz = await getCz(env, body.code);
  const mine = await myMemberStars(env, user, cz.seq);
  const founderIn = await isMember(env, cz.seq, cz.founder);
  const ok = user.role === "admin" || (founderIn ? mine.includes(cz.founder) : mine.length > 0);
  if (!ok) throw new HttpError(403, founderIn ? "名称和介绍由发起的道星修改" : "只有成员道星可以修改");
  const day = today();
  const used = cz.edit_day === day ? cz.edit_count : 0;
  if (used >= DAILY_EDITS) throw new HttpError(429, `每个星座每天最多修改 ${DAILY_EDITS} 次，请明天再改`);
  const name = text(body.name, "星座名称", 2, 20);
  const intro = text(body.intro, "星座介绍", 10, 500);
  const verdict = await moderate(env, `星座（几个修习小团体之间的联系网络）：${name}`, intro);
  await countStat(env, verdict.ok);
  if (!verdict.ok) return json({ status: "rejected", reason: verdict.reason });
  await env.DB.prepare("UPDATE xingzuo SET name = ?, intro = ?, edit_day = ?, edit_count = ? WHERE seq = ?")
    .bind(name, intro, day, used + 1, cz.seq)
    .run();
  await publish(env, cz.seq, `星座修改：${czCode(cz.seq)} ${name}`);
  return json({ status: "saved" });
}

// ---------------- 道星登记时顺便申请加入（daoxing.js 调用） ----------------
// 先检查星座在不在（登记之前），登记成功后再发出申请；仍要星座里的道星同意
export async function checkXingzuo(env, code) {
  return czCode((await getCz(env, code)).seq);
}
export async function joinOnRegister(env, code, star) {
  const cz = await getCz(env, code);
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM xingzuo_requests WHERE cz = ?").bind(cz.seq).first();
  if (n >= MAX_PENDING) throw new HttpError(429, "这个星座待确认的请求太多了，请以后在星座页面再申请");
  const id = randomId(12);
  await env.DB.prepare("INSERT INTO xingzuo_requests (id, cz, kind, from_star, to_star, created_at) VALUES (?, ?, 'join', ?, NULL, ?)")
    .bind(id, cz.seq, star, today())
    .run();
  return { code: czCode(cz.seq), status: "pending" };
}

// ---------------- 请求：申请加入 / 邀请加入 / 连线 ----------------
export async function requestXingzuo(request, body, env) {
  const user = await requireUser(request, env);
  const cz = await getCz(env, body.code);
  const kind = String(body.kind || "");
  const from = starSeq(body.from);
  await control(env, user, from);
  let to = null;
  if (kind === "join") {
    if (await isMember(env, cz.seq, from)) throw new HttpError(400, "这个道星已经在星座里了");
  } else if (kind === "invite" || kind === "link") {
    to = starSeq(body.to);
    if (to === from) throw new HttpError(400, "不能选自己");
    await getStar(env, to);
    if (!(await isMember(env, cz.seq, from))) throw new HttpError(403, "只有成员道星可以这样做");
    if (kind === "invite" && (await isMember(env, cz.seq, to))) throw new HttpError(400, "对方已经在星座里了");
    if (kind === "link") {
      if (!(await isMember(env, cz.seq, to))) throw new HttpError(400, "只能和同一个星座里的道星连线");
      const [a, b] = from < to ? [from, to] : [to, from];
      if (await env.DB.prepare("SELECT 1 FROM xingzuo_links WHERE cz = ? AND a = ? AND b = ?").bind(cz.seq, a, b).first())
        throw new HttpError(400, "已经连上了");
    }
  } else throw new HttpError(400, "操作不对");

  // 同样的请求（或对方已经发来的反向请求）不重复
  const dup = await env.DB.prepare(
    `SELECT id, from_star FROM xingzuo_requests WHERE cz = ? AND kind = ? AND
     ((from_star = ? AND COALESCE(to_star, 0) = ?) OR (kind != 'join' AND from_star = ? AND to_star = ?))`
  )
    .bind(cz.seq, kind, from, to || 0, to || 0, from)
    .first();
  if (dup && dup.from_star === from) return json({ status: "pending", id: dup.id });
  if (dup) return respond(env, user, dup.id, true); // 对方已经请求过：直接成立
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM xingzuo_requests WHERE cz = ?").bind(cz.seq).first();
  if (n >= MAX_PENDING) throw new HttpError(429, "这个星座待确认的请求太多了，请先处理一些");
  const id = randomId(12);
  await env.DB.prepare("INSERT INTO xingzuo_requests (id, cz, kind, from_star, to_star, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, cz.seq, kind, from, to, today())
    .run();
  return json({ status: "pending", id });
}

// ---------------- 回应：同意 / 拒绝 / 撤销 ----------------
export async function respondXingzuo(request, body, env) {
  const user = await requireUser(request, env);
  return respond(env, user, String(body.id || ""), !!body.accept);
}

async function respond(env, user, id, accept) {
  const r = await env.DB.prepare("SELECT * FROM xingzuo_requests WHERE id = ?").bind(id).first();
  if (!r) throw new HttpError(404, "这个请求已经处理过了");
  const cz = await env.DB.prepare("SELECT * FROM xingzuo WHERE seq = ?").bind(r.cz).first();
  const fromRow = await env.DB.prepare("SELECT user_id FROM daoxing WHERE seq = ?").bind(r.from_star).first();
  const requester = user.role === "admin" || fromRow?.user_id === user.id;
  let answerer;
  if (r.kind === "join") answerer = user.role === "admin" || (await myMemberStars(env, user, r.cz)).length > 0;
  else {
    const toRow = await env.DB.prepare("SELECT user_id FROM daoxing WHERE seq = ?").bind(r.to_star).first();
    answerer = user.role === "admin" || toRow?.user_id === user.id;
  }
  if (accept ? !answerer : !(answerer || requester)) throw new HttpError(403, "这个请求不需要你来处理");

  await env.DB.prepare("DELETE FROM xingzuo_requests WHERE id = ?").bind(id).run();
  if (!accept) return json({ status: "declined" });
  if (!cz || cz.status !== "listed") throw new HttpError(404, "这个星座已经不在了");

  const day = today();
  const joiner = r.kind === "join" ? r.from_star : r.kind === "invite" ? r.to_star : null;
  if (joiner) {
    await getStar(env, joiner);
    if (r.kind === "invite" && !(await isMember(env, r.cz, r.from_star))) throw new HttpError(400, "邀请你的道星已经离开了这个星座");
    await env.DB.prepare("INSERT OR IGNORE INTO xingzuo_members (cz, star, joined_at) VALUES (?, ?, ?)").bind(r.cz, joiner, day).run();
    await publish(env, r.cz, `星座 ${czCode(r.cz)}：道星 ${starCode(joiner)} 加入`);
    return json({ status: "joined" });
  }
  // 连线
  if (!(await isMember(env, r.cz, r.from_star)) || !(await isMember(env, r.cz, r.to_star))) throw new HttpError(400, "有一方已经离开了这个星座");
  const [a, b] = r.from_star < r.to_star ? [r.from_star, r.to_star] : [r.to_star, r.from_star];
  await env.DB.prepare("INSERT OR IGNORE INTO xingzuo_links (cz, a, b) VALUES (?, ?, ?)").bind(r.cz, a, b).run();
  await publish(env, r.cz, `星座 ${czCode(r.cz)}：${starCode(a)} 与 ${starCode(b)} 连线`);
  return json({ status: "linked" });
}

// ---------------- 离开 / 断开连线 / 平台移除 ----------------
export async function leaveXingzuo(request, body, env) {
  const user = await requireUser(request, env);
  const cz = await getCz(env, body.code);
  const star = starSeq(body.star);
  await control(env, user, star);
  if (!(await isMember(env, cz.seq, star))) throw new HttpError(400, "这个道星不在星座里");
  await removeMember(env, cz.seq, star);
  await publish(env, cz.seq, `星座 ${czCode(cz.seq)}：道星 ${starCode(star)} 离开`);
  return json({ ok: true });
}

export async function unlinkXingzuo(request, body, env) {
  const user = await requireUser(request, env);
  const cz = await getCz(env, body.code);
  let [a, b] = [starSeq(body.a), starSeq(body.b)];
  if (a > b) [a, b] = [b, a];
  const mine = await myMemberStars(env, user, cz.seq);
  if (user.role !== "admin" && !mine.includes(a) && !mine.includes(b)) throw new HttpError(403, "只有连线的任何一方可以断开");
  const res = await env.DB.prepare("DELETE FROM xingzuo_links WHERE cz = ? AND a = ? AND b = ?").bind(cz.seq, a, b).run();
  if (!res.meta?.changes && !res.changes) throw new HttpError(404, "没有这条连线");
  await publish(env, cz.seq, `星座 ${czCode(cz.seq)}：${starCode(a)} 与 ${starCode(b)} 断开`);
  return json({ ok: true });
}

export async function removeXingzuo(request, body, env) {
  const user = await requireUser(request, env);
  if (user.role !== "admin") throw new HttpError(403, "只有平台管理员可以这样操作");
  const cz = await getCz(env, body.code);
  await env.DB.batch([
    env.DB.prepare("UPDATE xingzuo SET status = 'removed' WHERE seq = ?").bind(cz.seq),
    env.DB.prepare("DELETE FROM xingzuo_members WHERE cz = ?").bind(cz.seq),
    env.DB.prepare("DELETE FROM xingzuo_links WHERE cz = ?").bind(cz.seq),
    env.DB.prepare("DELETE FROM xingzuo_requests WHERE cz = ?").bind(cz.seq),
  ]);
  await publish(env, cz.seq, `星座：平台移除 ${czCode(cz.seq)} ${cz.name}`);
  return json({ ok: true });
}

// ---------------- 我的星座和待处理的请求 ----------------
export async function myXingzuo(request, env) {
  const user = await requireUser(request, env);
  const { results: stars } = await env.DB.prepare("SELECT seq, name FROM daoxing WHERE user_id = ? AND status = 'listed' ORDER BY seq").bind(user.id).all();
  const mine = stars.map((s) => s.seq);
  const ph = mine.map(() => "?").join(",") || "NULL";
  const { results: mem } = await env.DB.prepare(
    `SELECT m.cz, m.star, x.name, x.founder FROM xingzuo_members m JOIN xingzuo x ON x.seq = m.cz WHERE x.status = 'listed' AND m.star IN (${ph}) ORDER BY m.cz`
  )
    .bind(...mine)
    .all();
  const czs = [...new Set(mem.map((m) => m.cz))];
  const ph2 = czs.map(() => "?").join(",") || "NULL";
  // 和我有关的请求：我发出的；发给我的道星的；以及申请加入我所在星座的
  const { results: reqs } = await env.DB.prepare(
    `SELECT r.*, x.name AS cz_name, f.name AS from_name, t.name AS to_name FROM xingzuo_requests r
     JOIN xingzuo x ON x.seq = r.cz LEFT JOIN daoxing f ON f.seq = r.from_star LEFT JOIN daoxing t ON t.seq = r.to_star
     WHERE r.from_star IN (${ph}) OR r.to_star IN (${ph}) OR (r.kind = 'join' AND r.cz IN (${ph2}))
     ORDER BY r.created_at`
  )
    .bind(...mine, ...mine, ...czs)
    .all();
  return json({
    stars: stars.map((s) => ({ code: starCode(s.seq), name: s.name })),
    memberships: mem.map((m) => ({ code: czCode(m.cz), name: m.name, star: starCode(m.star), founder: m.founder === m.star })),
    requests: reqs.map((r) => ({
      id: r.id,
      kind: r.kind,
      code: czCode(r.cz),
      czName: r.cz_name,
      from: starCode(r.from_star),
      fromName: r.from_name,
      to: r.to_star ? starCode(r.to_star) : "",
      toName: r.to_name || "",
      date: r.created_at,
      outgoing: mine.includes(r.from_star),
    })),
    admin: user.role === "admin",
  });
}

function text(v, name, min, max) {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (s.length < min || s.length > max) throw new HttpError(400, `${name}需要 ${min}–${max} 个字`);
  if (/[<>]/.test(s)) throw new HttpError(400, `${name}不能包含 < 或 >`);
  return s;
}
