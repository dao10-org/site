// 道星登记：三到七人的自治小团体，自愿在平台上公开自己，方便别人找到、加入、联系
//
// - 道星是共生之道道场的道星（其他道场用不用“道星”这种形式，由它们自己决定）。
//   道场只输出道义、文字、技术和方法，不管理道星的财务、人员和财物
// - 登记时可以顺便申请加入一个星座（可选）；星座里任何一个道星同意后才加入
// - 成员不足三人（登记人 + 在平台上加入的成员）时，道星处于“筹备中”；满三人才算成星
// - 道星之间没有上下级。几个道星可以连成“星座”（见 xingzuo.js），线是双方确认的，谁都不管谁
// - 登记要登录（以防垃圾信息），但页面上不显示登记人；AI 按两条底线审核文字
// - 平台按登记顺序给编号 S-0001、S-0002……，撤回后编号不再重复使用
// - 登记人可以修改、撤回；平台管理员可以移除（例如冒用他人名义、联系方式不是自己的）
// - 内容存在仓库 src/_daoxing/<编号>.json；每次保存 = 一次提交（重建一次网站）
import { HttpError, json, requireUser, today } from "./index.js";
import { moderate, countStat } from "./submit.js";
import { gh, githubCommit } from "./dojo.js";
import { dropStar, checkXingzuo, joinOnRegister } from "./xingzuo.js";
import { starCommunity, dropStarMembers } from "./community.js";

const DIR = "src/_daoxing";
const DAILY_NEW = 3; // 每个账号每天最多登记几个
const DAILY_EDITS = 5; // 每个道星每天最多修改几次
const MAX_ACTIVE = 10; // 每个账号最多同时登记几个
const FORMS = ["online", "offline", "both"]; // 线上 / 线下 / 线上兼线下
export const MIN_MEMBERS = 3; // 不足三人：筹备中

export const codeOf = (seq) => `S-${String(seq).padStart(4, "0")}`;
const seqOf = (code) => {
  const m = String(code || "").match(/^S-(\d{4,6})$/);
  if (!m) throw new HttpError(400, "道星编号不对");
  return Number(m[1]);
};
const filePath = (code) => `${DIR}/${code}.json`;

// ---------------- 登记 / 修改 ----------------
// body.code 为空 = 新登记；有 = 修改（登记人或平台管理员）
export async function saveDaoxing(request, body, env) {
  if (!env.GITHUB_TOKEN) throw new HttpError(503, "道星登记还在开通中，请稍后再试");
  const user = await requireUser(request, env);
  const admin = user.role === "admin";
  if (!body.agree) throw new HttpError(400, "请先确认登记须知");
  const day = today();

  let row = null;
  if (body.code) {
    row = await env.DB.prepare("SELECT * FROM daoxing WHERE seq = ?").bind(seqOf(body.code)).first();
    if (!row || row.status !== "listed") throw new HttpError(404, "没有找到这个道星");
    if (row.user_id !== user.id && !admin) throw new HttpError(403, "只有登记人可以修改");
    const used = row.edit_day === day ? row.edit_count : 0;
    if (used >= DAILY_EDITS) throw new HttpError(429, `每个道星每天最多修改 ${DAILY_EDITS} 次，请明天再改`);
  } else {
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM daoxing WHERE user_id = ? AND created_at = ?").bind(user.id, day).first();
    if (n >= DAILY_NEW) throw new HttpError(429, `每个账号每天最多登记 ${DAILY_NEW} 个道星，请明天再来`);
    const { m } = await env.DB.prepare("SELECT COUNT(*) AS m FROM daoxing WHERE user_id = ? AND status = 'listed'").bind(user.id).first();
    if (m >= MAX_ACTIVE) throw new HttpError(429, `每个账号最多登记 ${MAX_ACTIVE} 个道星`);
  }

  const d = check(body);
  // 登记时顺便申请加入的星座（可选，只在新登记时）；先检查，免得编号白占
  const cz = !row && body.xingzuo ? await checkXingzuo(env, body.xingzuo) : null;

  // AI 审核（只看文字）
  const all = [
    `形式：${{ online: "线上", offline: "线下", both: "线上兼线下" }[d.form]}　国家/地区：${d.country || "不限"}　城市：${d.city || "—"}`,
    `语言：${d.languages.join("、")}`,
    `介绍：${d.intro}`,
    `联系方式：\n${d.contacts.map((c) => `${c.label}：${c.value}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n");
  const verdict = await moderate(env, `道星登记（三到七人的修习小团体，自愿公开）：${d.name}`, all);
  await countStat(env, verdict.ok);
  if (!verdict.ok) return json({ status: "rejected", reason: verdict.reason });

  if (row) {
    const old = await readEntry(env, codeOf(row.seq));
    const entry = { code: codeOf(row.seq), ...d, registered: old?.registered || row.created_at, updated: day };
    await githubCommit(env, { [filePath(entry.code)]: JSON.stringify(entry, null, 2) + "\n" }, `道星修改：${entry.code} ${d.name}`);
    const used = row.edit_day === day ? row.edit_count : 0;
    await env.DB.prepare("UPDATE daoxing SET name = ?, edit_day = ?, edit_count = ? WHERE seq = ?").bind(d.name, day, used + 1, row.seq).run();
    return json({ status: "saved", code: entry.code, url: `/zh/dojos/gongsheng/daoxing/#${entry.code}` });
  }

  // 新登记：先占一个编号，提交失败就把这一行标成 failed（编号跳过，不重复使用）
  const ins = await env.DB.prepare("INSERT INTO daoxing (user_id, name, status, created_at) VALUES (?, ?, 'listed', ?) RETURNING seq")
    .bind(user.id, d.name, day)
    .first();
  const code = codeOf(ins.seq);
  const entry = { code, ...d, registered: day, updated: day };
  try {
    await githubCommit(env, { [filePath(code)]: JSON.stringify(entry, null, 2) + "\n" }, `道星登记：${code} ${d.name}`);
  } catch (e) {
    await env.DB.prepare("UPDATE daoxing SET status = 'failed' WHERE seq = ?").bind(ins.seq).run();
    throw e;
  }
  let xingzuo = null;
  if (cz) {
    try {
      xingzuo = await joinOnRegister(env, cz, ins.seq);
    } catch (e) {
      xingzuo = { code: cz, error: e.message };
    }
  }
  return json({ status: "listed", code, url: `/zh/dojos/gongsheng/daoxing/#${code}`, xingzuo });
}

// ---------------- 各道星的人数（公开，只有人数，不含名单） ----------------
// 人数 = 登记人 + 在平台上加入的成员；不足三人显示“筹备中”
export async function daoxingStatus(env) {
  const { results } = await env.DB.prepare(
    `SELECT d.seq, (CASE WHEN d.user_id IS NULL THEN 0 ELSE 1 END) + (SELECT COUNT(*) FROM star_members m WHERE m.seq = d.seq) AS n
     FROM daoxing d WHERE d.status = 'listed'`
  ).all();
  const stars = {};
  for (const r of results) stars[codeOf(r.seq)] = { members: r.n, forming: r.n < MIN_MEMBERS };
  return json({ min: MIN_MEMBERS, stars });
}

// ---------------- 我能管理的道星 ----------------
export async function myDaoxing(request, env) {
  const user = await requireUser(request, env);
  const admin = user.role === "admin";
  const { results } = admin
    ? await env.DB.prepare("SELECT seq, name, status, created_at AS date, user_id = ? AS mine FROM daoxing WHERE status = 'listed' ORDER BY seq").bind(user.id).all()
    : await env.DB.prepare("SELECT seq, name, status, created_at AS date, 1 AS mine FROM daoxing WHERE user_id = ? AND status = 'listed' ORDER BY seq").bind(user.id).all();
  const mine = results.filter((r) => r.mine).map((r) => r.seq);
  return json({ admin, items: results.map(({ seq, ...r }) => ({ code: codeOf(seq), ...r, mine: !!r.mine })), ...(await starCommunity(env, mine, user.id)) });
}

// ---------------- 撤回 / 移除 ----------------
// withdraw（登记人或平台管理员）| remove（平台管理员，例如冒用他人名义）
export async function daoxingAction(request, body, env) {
  const user = await requireUser(request, env);
  const admin = user.role === "admin";
  const row = await env.DB.prepare("SELECT * FROM daoxing WHERE seq = ?").bind(seqOf(body.code)).first();
  if (!row || row.status !== "listed") throw new HttpError(404, "没有找到这个道星");
  const action = String(body.action || "");
  if (!["withdraw", "remove"].includes(action)) throw new HttpError(400, "操作不对");
  if (action === "remove" ? !admin : !(admin || row.user_id === user.id)) throw new HttpError(403, "只有登记人或平台管理员可以这样操作");
  const code = codeOf(row.seq);
  if (await readEntry(env, code)) {
    await githubCommit(env, { [filePath(code)]: null }, action === "remove" ? `道星：平台移除 ${code} ${row.name}` : `道星：撤回 ${code} ${row.name}`);
  }
  await env.DB.prepare("UPDATE daoxing SET status = ? WHERE seq = ?").bind(action === "remove" ? "removed" : "withdrawn", row.seq).run();
  await dropStar(env, row.seq); // 随之离开所有星座
  await dropStarMembers(env, row.seq); // 成员关系和加入申请一并清掉
  return json({ ok: true });
}

async function readEntry(env, code) {
  const f = await gh(env, "GET", `/contents/${filePath(code)}?ref=main`);
  if (!f) return null;
  const bytes = Uint8Array.from(atob(f.content.replace(/\n/g, "")), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

// ---------------- 校验 ----------------
function check(b) {
  const form = String(b.form || "");
  if (!FORMS.includes(form)) throw new HttpError(400, "请选择形式：线上、线下，或线上兼线下");
  const country = text(b.country, "国家或地区", 0, 30);
  if (form !== "online" && !country) throw new HttpError(400, "有线下聚会的道星，请填写所在的国家或地区");
  const languages = list(b.languages, "语言", 20, 6);
  if (!languages.length) throw new HttpError(400, "请至少选择一种常用语言");
  const contacts = (Array.isArray(b.contacts) ? b.contacts : [])
    .map((c) => ({ label: text(c && c.label, "联系方式名称", 0, 20), value: text(c && c.value, "联系方式", 0, 200) }))
    .filter((c) => c.value);
  if (!contacts.length) throw new HttpError(400, "请至少留一种公开的联系方式，否则别人找不到你们");
  if (contacts.length > 8) throw new HttpError(400, "联系方式最多 8 项");
  for (const c of contacts) if (/^(javascript|data|vbscript):/i.test(c.value)) throw new HttpError(400, "联系方式格式不对");
  return {
    name: text(b.name, "名称", 2, 30),
    form,
    country,
    city: text(b.city, "城市", 0, 30),
    languages,
    open: b.open !== false, // 是否欢迎新人（满七人时可以关掉）
    visit: b.visit === true, // 是否欢迎别人来交流（默认不标，由道星自己勾选）
    intro: text(b.intro, "介绍", 10, 500),
    contacts,
  };
}

function list(v, name, max, n) {
  const a = [...new Set((Array.isArray(v) ? v : []).map((t) => text(t, name, 1, max)))];
  if (a.length > n) throw new HttpError(400, `${name}最多 ${n} 个`);
  return a;
}

function text(v, name, min, max) {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (s.length < min || s.length > max) throw new HttpError(400, min ? `${name}需要 ${min}–${max} 个字` : `${name}不能超过 ${max} 个字`);
  if (/[<>]/.test(s)) throw new HttpError(400, `${name}不能包含 < 或 >`);
  return s;
}
