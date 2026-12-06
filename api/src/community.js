// 关注与加入、道场公告、通知
//
// 一个人只有一个平台账号，人人平等。账号和道场、道星之间可以有“关系”，可以同时有多个：
//   关注 —— 自己点一下，随时取消。只有本人看得到，道场只看到人数。
//   成员 —— 自己申请，道场管理员（道星则是登记人）同意；随时可以退出。
//   管理员 —— 道场任命（已有）。
// 谁关注了、谁加入了，都不公开：平台上有来自中国大陆的读者，名单泄露可能给他们带来风险。
//
// 通知有三种收法，内容相同：
//   站内通知 —— 登录后页头的“通知”，不需要任何个人信息
//   浏览器推送 —— 见 push.js
//   订阅源（Atom）—— /api/feed/<道场代号>.xml，不用登录，只含公开的内容
// 通知的内容：道场名下的新文章（定时任务从网站的 /zh/updates.json 发现）和道场公告。

import { HttpError, json, requireUser, randomId, today } from "./index.js";
import { moderate, countStat } from "./submit.js";
import { requireDojoAdmin } from "./dojo.js";
import { codeOf } from "./daoxing.js";
import { queuePush, drainPush } from "./push.js";

const MAX_FOLLOWS = 100;
const MAX_PENDING = 10; // 每人同时最多几个待处理的申请
const KEEP_DAYS = 90; // 通知保留多久
const NOTICES_PER_DAY = 5; // 每个道场每天最多发几条公告
const now = () => Date.now(); // 通知相关的时间都用毫秒，避免同一秒里先后发生的事分不出先后
const DAY = 86400 * 1000;
const DOJO_URL = (slug) => `/zh/dojos/${slug}/`;
const STAR_URL = (seq) => `/zh/dojos/gongsheng/daoxing/#${codeOf(seq)}`;

// ---------------- 杂项设置 ----------------
async function getMeta(env, key) {
  const r = await env.DB.prepare("SELECT value FROM site_meta WHERE key = ?").bind(key).first();
  return r ? JSON.parse(r.value) : null;
}
async function setMeta(env, key, value) {
  await env.DB.prepare("INSERT INTO site_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(key, JSON.stringify(value))
    .run();
}

// 道场名称表（定时任务从网站同步）。还没同步过时，只检查代号格式
async function dojoNames(env) {
  return (await getMeta(env, "dojos")) || {};
}
async function checkDojo(env, v) {
  const slug = String(v || "").trim();
  if (!/^[a-z0-9-]{2,40}$/.test(slug)) throw new HttpError(400, "道场代号不对");
  const names = await dojoNames(env);
  if (Object.keys(names).length && !names[slug]) throw new HttpError(404, "没有这个道场");
  return { slug, name: names[slug] || slug };
}
async function checkStar(env, v) {
  const m = String(v || "").match(/^S-(\d{4,6})$/);
  if (!m) throw new HttpError(400, "道星编号不对");
  const row = await env.DB.prepare("SELECT * FROM daoxing WHERE seq = ? AND status = 'listed'").bind(Number(m[1])).first();
  if (!row) throw new HttpError(404, "没有找到这个道星");
  return row;
}

const isMemberOf = async (env, userId, slug) =>
  !!(await env.DB.prepare("SELECT 1 FROM dojo_admins WHERE dojo_slug = ? AND user_id = ?").bind(slug, userId).first());

// 第一次关注或加入时，从现在开始算“未读”
async function startNotices(env, user) {
  if (!user.notices_seen) await env.DB.prepare("UPDATE users SET notices_seen = ? WHERE id = ? AND notices_seen = 0").bind(now(), user.id).run();
}

async function note(env, userIds, title, url) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return;
  const t = now();
  await env.DB.batch(ids.map((id) => env.DB.prepare("INSERT INTO user_notes (user_id, title, url, created_at) VALUES (?, ?, ?, ?)").bind(id, title, url, t)));
  await queuePush(env, ids, { t: "共道文明", b: title, u: url || "/zh/notices/" });
}

// ---------------- 我和道场、道星的关系（/api/me 用） ----------------
export async function relations(user, env) {
  const [f, p, s, admin, starAdmin] = await Promise.all([
    env.DB.prepare("SELECT dojo_slug FROM follows WHERE user_id = ? ORDER BY created_at").bind(user.id).all(),
    env.DB.prepare("SELECT kind, target FROM join_requests WHERE user_id = ?").bind(user.id).all(),
    env.DB.prepare("SELECT m.seq, d.name FROM star_members m JOIN daoxing d ON d.seq = m.seq WHERE m.user_id = ? AND d.status = 'listed' ORDER BY m.seq")
      .bind(user.id)
      .all(),
    // 我管理的道场里，等我处理的加入申请
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM join_requests r JOIN dojo_admins a ON a.dojo_slug = r.target AND a.role = 'admin' WHERE r.kind = 'dojo' AND a.user_id = ?"
    )
      .bind(user.id)
      .first(),
    // 我登记的道星里，等我处理的加入申请
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM join_requests r JOIN daoxing d ON r.kind = 'star' AND d.seq = CAST(r.target AS INTEGER) WHERE d.user_id = ? AND d.status = 'listed'"
    )
      .bind(user.id)
      .first(),
  ]);
  const pending = p.results.map((r) => (r.kind === "star" ? { kind: "star", target: codeOf(Number(r.target)) } : r));
  return {
    follows: f.results.map((r) => r.dojo_slug),
    pending,
    stars: s.results.map((r) => ({ code: codeOf(r.seq), name: r.name })),
    toHandle: admin.n + starAdmin.n,
    unread: await unreadCount(user, env),
  };
}

// ---------------- 关注 ----------------
export async function follow(request, body, env) {
  const user = await requireUser(request, env);
  const { slug } = await checkDojo(env, body.slug);
  if (body.on === false) {
    await env.DB.prepare("DELETE FROM follows WHERE user_id = ? AND dojo_slug = ?").bind(user.id, slug).run();
  } else {
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM follows WHERE user_id = ?").bind(user.id).first();
    if (n >= MAX_FOLLOWS) throw new HttpError(429, `最多关注 ${MAX_FOLLOWS} 个道场`);
    await env.DB.prepare("INSERT OR IGNORE INTO follows (user_id, dojo_slug, created_at) VALUES (?, ?, ?)").bind(user.id, slug, now()).run();
    await startNotices(env, user);
  }
  return json({ ok: true, following: body.on !== false });
}

// 一次关注多个（注册后的“关注哪些道场”一步）
export async function followMany(request, body, env) {
  const user = await requireUser(request, env);
  const slugs = [...new Set((Array.isArray(body.slugs) ? body.slugs : []).map(String))].slice(0, 20);
  for (const s of slugs) await follow(request, { slug: s, on: true }, env);
  return json({ ok: true });
}

// ---------------- 申请加入 / 取消 / 退出 ----------------
// kind: dojo（target = 道场代号）| star（target = 道星编号 S-0001）
export async function joinRequest(request, body, env) {
  const user = await requireUser(request, env);
  const kind = body.kind === "star" ? "star" : "dojo";
  const text = String(body.note || "").replace(/\s+/g, " ").trim();
  if (text.length > 200) throw new HttpError(400, "附言不能超过 200 字");
  if (/[<>]/.test(text)) throw new HttpError(400, "附言不能包含 < 或 >");
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM join_requests WHERE user_id = ?").bind(user.id).first();
  if (n >= MAX_PENDING) throw new HttpError(429, `你已经有 ${MAX_PENDING} 个申请在等待处理，请等对方回复后再申请`);

  let target, admins, title, url;
  if (kind === "dojo") {
    const d = await checkDojo(env, body.target);
    if (await isMemberOf(env, user.id, d.slug)) throw new HttpError(409, "你已经是这个道场的成员了");
    const { results } = await env.DB.prepare("SELECT user_id FROM dojo_admins WHERE dojo_slug = ? AND role = 'admin'").bind(d.slug).all();
    if (!results.length) throw new HttpError(400, "这个道场暂时没有管理员处理申请");
    target = d.slug;
    admins = results.map((r) => r.user_id);
    title = `${user.display_name} 申请加入「${d.name}」`;
    url = `/zh/dojo-admin/?d=${encodeURIComponent(d.slug)}#members`;
  } else {
    const s = await checkStar(env, body.target);
    if (s.user_id === user.id) throw new HttpError(409, "你是这个道星的登记人，本来就是成员");
    if (await env.DB.prepare("SELECT 1 FROM star_members WHERE seq = ? AND user_id = ?").bind(s.seq, user.id).first())
      throw new HttpError(409, "你已经是这个道星的成员了");
    if (!s.user_id) throw new HttpError(400, "这个道星目前没有人在平台上处理申请，请用它公开的联系方式联系");
    target = String(s.seq);
    admins = [s.user_id];
    title = `${user.display_name} 申请加入道星 ${codeOf(s.seq)} ${s.name}`;
    url = STAR_URL(s.seq);
  }
  const r = await env.DB.prepare("INSERT OR IGNORE INTO join_requests (kind, target, user_id, note, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(kind, target, user.id, text || null, today())
    .run();
  const added = (r.meta ? r.meta.changes : r.changes) > 0;
  if (added) await note(env, admins, title, url);
  return json({ ok: true });
}

export async function joinCancel(request, body, env) {
  const user = await requireUser(request, env);
  const { kind, target } = await normTarget(env, body);
  await env.DB.prepare("DELETE FROM join_requests WHERE kind = ? AND target = ? AND user_id = ?").bind(kind, target, user.id).run();
  return json({ ok: true });
}

export async function leave(request, body, env) {
  const user = await requireUser(request, env);
  const { kind, target } = await normTarget(env, body);
  if (kind === "dojo") {
    const row = await env.DB.prepare("SELECT role FROM dojo_admins WHERE dojo_slug = ? AND user_id = ?").bind(target, user.id).first();
    if (!row) throw new HttpError(404, "你不是这个道场的成员");
    if (row.role === "admin") throw new HttpError(400, "你是这个道场的管理员。请在“管理道场”的成员页里处理（道场至少要留一位管理员）");
    await env.DB.prepare("DELETE FROM dojo_admins WHERE dojo_slug = ? AND user_id = ?").bind(target, user.id).run();
  } else {
    await env.DB.prepare("DELETE FROM star_members WHERE seq = ? AND user_id = ?").bind(Number(target), user.id).run();
  }
  return json({ ok: true });
}

async function normTarget(env, body) {
  if (body.kind === "star") {
    const m = String(body.target || "").match(/^S-(\d{4,6})$/);
    if (!m) throw new HttpError(400, "道星编号不对");
    return { kind: "star", target: String(Number(m[1])) };
  }
  return { kind: "dojo", target: (await checkDojo(env, body.target)).slug };
}

// ---------------- 处理申请（道场管理员 / 道星登记人） ----------------
// body: { kind, target, username, accept: true|false }
export async function joinRespond(request, body, env) {
  const { kind, target, name, url } = await requireJoinAdmin(request, env, body);
  const applicant = await env.DB.prepare("SELECT id FROM users WHERE username = ?").bind(String(body.username || "").toLowerCase()).first();
  const req = applicant
    ? await env.DB.prepare("SELECT 1 FROM join_requests WHERE kind = ? AND target = ? AND user_id = ?").bind(kind, target, applicant.id).first()
    : null;
  if (!req) throw new HttpError(404, "没有这个申请（可能对方已经取消）");
  const steps = [env.DB.prepare("DELETE FROM join_requests WHERE kind = ? AND target = ? AND user_id = ?").bind(kind, target, applicant.id)];
  if (body.accept) {
    steps.push(
      kind === "dojo"
        ? env.DB.prepare("INSERT OR IGNORE INTO dojo_admins (dojo_slug, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").bind(target, applicant.id, now())
        : env.DB.prepare("INSERT OR IGNORE INTO star_members (seq, user_id, created_at) VALUES (?, ?, ?)").bind(Number(target), applicant.id, today())
    );
  }
  await env.DB.batch(steps);
  if (body.accept) await startNotices(env, { id: applicant.id, notices_seen: 0 });
  await note(env, [applicant.id], body.accept ? `你已加入${name}` : `你申请加入${name}，这次没有通过`, url);
  return json({ ok: true });
}

// 道星登记人把成员移出（道场成员的移出沿用“管理道场”里的成员管理）
export async function starRemoveMember(request, body, env) {
  const { target } = await requireJoinAdmin(request, env, { ...body, kind: "star" });
  const u = await env.DB.prepare("SELECT id FROM users WHERE username = ?").bind(String(body.username || "").toLowerCase()).first();
  if (u) await env.DB.prepare("DELETE FROM star_members WHERE seq = ? AND user_id = ?").bind(Number(target), u.id).run();
  return json({ ok: true });
}

async function requireJoinAdmin(request, env, body) {
  if (body.kind === "star") {
    const user = await requireUser(request, env);
    const s = await checkStar(env, body.target);
    if (s.user_id !== user.id) throw new HttpError(403, "只有这个道星的登记人可以处理");
    return { user, kind: "star", target: String(s.seq), name: `道星 ${codeOf(s.seq)} ${s.name}`, url: STAR_URL(s.seq) };
  }
  const { user, slug } = await requireDojoAdmin(request, env, body.target);
  const { name } = await checkDojo(env, slug);
  return { user, kind: "dojo", target: slug, name: `「${name}」`, url: DOJO_URL(slug) };
}

// ---------------- 管理页面要用的数据 ----------------
// 道场管理员：关注人数（看不到是谁）、待处理的申请、公告
export async function dojoCommunity(env, slug) {
  const [f, r, n] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM follows WHERE dojo_slug = ?").bind(slug).first(),
    env.DB.prepare(
      "SELECT u.username, u.display_name AS displayName, r.note, r.created_at AS date FROM join_requests r JOIN users u ON u.id = r.user_id WHERE r.kind = 'dojo' AND r.target = ? ORDER BY r.created_at"
    )
      .bind(slug)
      .all(),
    env.DB.prepare("SELECT id, title, body, audience, created_at AS time FROM feed WHERE dojo_slug = ? AND kind = 'notice' ORDER BY created_at DESC LIMIT 50")
      .bind(slug)
      .all(),
  ]);
  return { followers: f.n, requests: r.results, notices: n.results };
}

// 道星登记人：每个道星的申请和成员
export async function starCommunity(env, seqs, userId) {
  const out = {};
  for (const seq of seqs) {
    const [r, m] = await Promise.all([
      env.DB.prepare(
        "SELECT u.username, u.display_name AS displayName, r.note, r.created_at AS date FROM join_requests r JOIN users u ON u.id = r.user_id WHERE r.kind = 'star' AND r.target = ? ORDER BY r.created_at"
      )
        .bind(String(seq))
        .all(),
      env.DB.prepare(
        "SELECT u.username, u.display_name AS displayName, m.created_at AS date FROM star_members m JOIN users u ON u.id = m.user_id WHERE m.seq = ? ORDER BY m.created_at"
      )
        .bind(seq)
        .all(),
    ]);
    out[codeOf(seq)] = { requests: r.results, members: m.results };
  }
  const [j, p] = await Promise.all([
    env.DB.prepare("SELECT seq FROM star_members WHERE user_id = ?").bind(userId).all(),
    env.DB.prepare("SELECT target FROM join_requests WHERE kind = 'star' AND user_id = ?").bind(userId).all(),
  ]);
  return { stars: out, joined: j.results.map((r) => codeOf(r.seq)), pending: p.results.map((r) => codeOf(Number(r.target))) };
}

// 道星撤回或被移除时，清掉成员和申请
export async function dropStarMembers(env, seq) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM star_members WHERE seq = ?").bind(seq),
    env.DB.prepare("DELETE FROM join_requests WHERE kind = 'star' AND target = ?").bind(String(seq)),
  ]);
}

// ---------------- 道场公告 ----------------
export async function postNotice(request, body, env, ctx) {
  const { user, slug } = await requireDojoAdmin(request, env, body.slug);
  const title = String(body.title || "").replace(/\s+/g, " ").trim();
  const text = String(body.body || "").replace(/\r\n/g, "\n").trim();
  const audience = body.audience === "members" ? "members" : "all";
  if (title.length < 2 || title.length > 60) throw new HttpError(400, "标题需要 2–60 个字");
  if (text.length > 2000) throw new HttpError(400, "正文不能超过 2000 字");
  if (/[<>]/.test(title)) throw new HttpError(400, "标题不能包含 < 或 >");
  const dayStart = now() - (now() % DAY);
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM feed WHERE dojo_slug = ? AND kind = 'notice' AND created_at >= ?").bind(slug, dayStart).first();
  if (n >= NOTICES_PER_DAY) throw new HttpError(429, `每个道场每天最多发 ${NOTICES_PER_DAY} 条公告`);

  // 公开的公告会显示在道场页面和订阅源里，和投稿一样按两条底线审核；只给成员的不公开，也一样审核
  const verdict = await moderate(env, `道场公告：${title}`, text || title);
  await countStat(env, verdict.ok);
  if (!verdict.ok) return json({ status: "rejected", reason: verdict.reason });

  const id = randomId(12);
  await env.DB.prepare("INSERT INTO feed (id, dojo_slug, kind, title, body, audience, created_at) VALUES (?, ?, 'notice', ?, ?, ?, ?)")
    .bind(id, slug, title, text || null, audience, now())
    .run();
  const { name } = await checkDojo(env, slug);
  const who = (await subscribers(env, slug, audience)).filter((u) => u !== user.id);
  await queuePush(env, who, { t: name, b: title, u: `${DOJO_URL(slug)}#notice-${id}` });
  const send = drainPush(env).catch((e) => console.error("drain", e && e.message));
  if (ctx && ctx.waitUntil) ctx.waitUntil(send);
  else await send;
  return json({ status: "published", id });
}

export async function deleteNotice(request, body, env) {
  const { slug } = await requireDojoAdmin(request, env, body.slug);
  await env.DB.prepare("DELETE FROM feed WHERE id = ? AND dojo_slug = ? AND kind = 'notice'").bind(String(body.id || ""), slug).run();
  return json({ ok: true });
}

// 道场页面上公开显示的公告（不需要登录）
export async function publicNotices(url, env) {
  const { slug } = await checkDojo(env, url.searchParams.get("d"));
  const { results } = await env.DB.prepare(
    "SELECT id, title, body, created_at AS time FROM feed WHERE dojo_slug = ? AND kind = 'notice' AND audience = 'all' ORDER BY created_at DESC LIMIT 10"
  )
    .bind(slug)
    .all();
  return json({ items: results });
}

// 关注者 + 成员（audience = all），或只有成员（members）
async function subscribers(env, slug, audience) {
  const m = await env.DB.prepare("SELECT user_id FROM dojo_admins WHERE dojo_slug = ?").bind(slug).all();
  const ids = m.results.map((r) => r.user_id);
  if (audience === "all") {
    const f = await env.DB.prepare("SELECT user_id FROM follows WHERE dojo_slug = ?").bind(slug).all();
    ids.push(...f.results.map((r) => r.user_id));
  }
  return [...new Set(ids)];
}

// ---------------- 站内通知 ----------------
// 我关注的道场的公开动态 + 我所在道场的全部动态；只列关注或加入前一周以来的，免得一关注就涌出一大堆旧文章
const LOOKBACK = 7 * 86400 * 1000;
const MY_FEED = `
  FROM feed f
  WHERE f.created_at > ?
    AND (EXISTS (SELECT 1 FROM follows w WHERE w.user_id = ? AND w.dojo_slug = f.dojo_slug AND f.audience = 'all' AND f.created_at > w.created_at - ${LOOKBACK})
      OR EXISTS (SELECT 1 FROM dojo_admins a WHERE a.user_id = ? AND a.dojo_slug = f.dojo_slug AND f.created_at > a.joined_at - ${LOOKBACK}))`;

async function unreadCount(user, env) {
  const since = Math.max(user.notices_seen || 0, now() - KEEP_DAYS * DAY);
  if (!user.notices_seen) {
    const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM user_notes WHERE user_id = ? AND created_at > ?").bind(user.id, since).first();
    return r.n;
  }
  const [a, b] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS n ${MY_FEED}`).bind(since, user.id, user.id).first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM user_notes WHERE user_id = ? AND created_at > ?").bind(user.id, since).first(),
  ]);
  return a.n + b.n;
}

export async function notifications(request, env) {
  const user = await requireUser(request, env);
  const since = now() - KEEP_DAYS * DAY;
  const names = await dojoNames(env);
  const [a, b] = await Promise.all([
    env.DB.prepare(`SELECT f.id, f.dojo_slug AS dojo, f.kind, f.title, f.body, f.url, f.audience, f.created_at AS time ${MY_FEED} ORDER BY f.created_at DESC LIMIT 60`)
      .bind(since, user.id, user.id)
      .all(),
    env.DB.prepare("SELECT id, title, url, created_at AS time FROM user_notes WHERE user_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 40")
      .bind(user.id, since)
      .all(),
  ]);
  const items = [
    ...a.results.map((r) => ({
      ...r,
      dojoName: names[r.dojo] || r.dojo,
      url: r.kind === "post" ? r.url : `${DOJO_URL(r.dojo)}#notice-${r.id}`,
    })),
    ...b.results.map((r) => ({ id: "n" + r.id, kind: "note", title: r.title, url: r.url, time: r.time })),
  ].sort((x, y) => y.time - x.time);
  return json({ items, seen: user.notices_seen || 0 });
}

export async function notificationsSeen(request, env) {
  const user = await requireUser(request, env);
  await env.DB.prepare("UPDATE users SET notices_seen = ? WHERE id = ?").bind(now(), user.id).run();
  return json({ ok: true });
}

// ---------------- 订阅源（Atom） ----------------
export async function atomFeed(url, env, slugIn) {
  let d;
  try {
    d = await checkDojo(env, slugIn);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const origin = url.origin;
  const { results } = await env.DB.prepare(
    "SELECT * FROM feed WHERE dojo_slug = ? AND audience = 'all' ORDER BY created_at DESC LIMIT 30"
  )
    .bind(d.slug)
    .all();
  const x = (s) => String(s ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);
  const iso = (t) => new Date(t).toISOString();
  const home = origin + DOJO_URL(d.slug);
  const entries = results
    .map((r) => {
      const link = r.kind === "post" ? origin + r.url : `${home}#notice-${r.id}`;
      return `<entry><id>${x(r.kind === "post" ? origin + r.url : `tag:dao10.org,2026:notice:${r.id}`)}</id><title>${x(
        (r.kind === "notice" ? "【公告】" : "") + r.title
      )}</title><link href="${x(link)}"/><updated>${iso(r.created_at)}</updated>${r.body ? `<content type="text">${x(r.body)}</content>` : ""}</entry>`;
    })
    .join("\n");
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<id>${x(home)}</id><title>${x(d.name)} · 共道文明</title><link href="${x(home)}"/><link rel="self" href="${x(`${origin}/api/feed/${d.slug}.xml`)}"/>
<updated>${iso(results[0] ? results[0].created_at : 0)}</updated><author><name>${x(d.name)}</name></author>
${entries}
</feed>`;
  return new Response(xml, { headers: { "Content-Type": "application/atom+xml; charset=utf-8", "Cache-Control": "public, max-age=600" } });
}

// ---------------- 定时任务：发现新文章、发推送、清理 ----------------
export async function syncFeed(env) {
  const origin = env.SITE_ORIGIN || "https://dao10.org";
  let data;
  try {
    const res = await fetch(`${origin}/zh/updates.json?t=${now()}`, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`status ${res.status}`);
    data = await res.json();
  } catch (e) {
    console.error("updates.json", e && e.message);
    return;
  }
  if (data.dojos && typeof data.dojos === "object") await setMeta(env, "dojos", data.dojos);
  const posts = (Array.isArray(data.posts) ? data.posts : []).filter((p) => p && p.s && p.u && p.t);
  if (!posts.length) return;

  const seeded = await env.DB.prepare("SELECT 1 FROM feed WHERE kind = 'post' LIMIT 1").first();
  const { results } = await env.DB.prepare("SELECT id FROM feed WHERE kind = 'post'").all();
  const known = new Set(results.map((r) => r.id));
  const fresh = posts.filter((p) => !known.has("p:" + p.u));
  if (!fresh.length) return;

  const t = now();
  // 第一次同步：把已有的文章按发表日期记下来，不发通知
  await env.DB.batch(
    fresh.map((p) =>
      env.DB.prepare("INSERT OR IGNORE INTO feed (id, dojo_slug, kind, title, url, audience, created_at) VALUES (?, ?, 'post', ?, ?, 'all', ?)").bind(
        "p:" + p.u,
        String(p.s),
        String(p.t).slice(0, 200),
        String(p.u),
        seeded ? t : Date.parse(p.d || 0) || 0
      )
    )
  );
  if (!seeded) return;
  const names = data.dojos || {};
  for (const p of fresh) {
    await queuePush(env, await subscribers(env, p.s, "all"), { t: names[p.s] || p.s, b: `新文章：${p.t}`, u: p.u });
  }
}

export async function communityCron(env) {
  await syncFeed(env);
  await drainPush(env);
  const cutoff = now() - KEEP_DAYS * DAY;
  await env.DB.prepare("DELETE FROM user_notes WHERE created_at < ?").bind(cutoff).run();
}
