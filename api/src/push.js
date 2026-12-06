// 浏览器推送（Web Push）：不需要邮箱，也不需要装 App。
//
// - 用户在“通知”页面点“开启推送”，浏览器生成一个推送地址（由谷歌、苹果、Mozilla、微软的推送服务提供）和一对公钥，交给我们保存。
// - 有新通知时，我们用这对公钥把内容加密（RFC 8291），再发到那个推送地址。推送服务只负责转交，看不到内容。
// - 我们的身份用 VAPID 签名证明（RFC 8292）。VAPID 密钥由后台第一次用到时自己生成，存在数据库里，不需要人手设置。
// - 推送地址只允许发往这几家推送服务，防止被人填一个任意网址，让我们的服务器去访问。
// - 全部用 Web Crypto，不用第三方库。

import { HttpError, json, requireUser, sha256, today } from "./index.js";

const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome、Edge（安卓）、三星等
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/, // Safari、苹果手机（添加到主屏幕后）
  /^[a-z0-9-]+\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/, // Edge（Windows）
];
const MAX_SUBS = 10; // 每个账号最多几个浏览器
const BATCH = 30; // 每次最多发多少条（Cloudflare 对每次运行的外部请求数有限制）
const SUBJECT = "https://dao10.org";

const enc = new TextEncoder();
export const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s) =>
  Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) out.set(p, (o += p.length) - p.length);
  return out;
};

// ---------------- VAPID 密钥 ----------------
async function vapid(env) {
  let row = await env.DB.prepare("SELECT value FROM site_meta WHERE key = 'vapid'").first();
  if (!row) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const value = JSON.stringify({
      jwk: await crypto.subtle.exportKey("jwk", kp.privateKey),
      pub: b64u(await crypto.subtle.exportKey("raw", kp.publicKey)),
    });
    // 两个请求同时生成时，只保留先写进去的那一个
    await env.DB.prepare("INSERT OR IGNORE INTO site_meta (key, value) VALUES ('vapid', ?)").bind(value).run();
    row = await env.DB.prepare("SELECT value FROM site_meta WHERE key = 'vapid'").first();
  }
  const { jwk, pub } = JSON.parse(row.value);
  return { pub, key: await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]) };
}

async function vapidJwt(key, endpoint) {
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64u(sig)}`;
}

// ---------------- 加密（RFC 8291，aes128gcm） ----------------
async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

export async function encryptPayload(p256dh, authSecret, plaintext) {
  const uaPublic = unb64u(p256dh);
  const auth = unb64u(authSecret);
  const local = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));

  const ikm = await hkdf(auth, shared, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);

  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const data = concat(enc.encode(plaintext), new Uint8Array([2])); // 0x02 = 最后一段
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, data));
  const rs = new Uint8Array([0, 0, 16, 0]); // 记录大小 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

// 发给一个浏览器。返回 "ok" | "gone"（订阅已失效，应删除）| "fail"
async function sendOne(env, sub, payload) {
  const { pub, key } = await vapid(env);
  const body = await encryptPayload(sub.p256dh, sub.auth, JSON.stringify(payload));
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      TTL: "86400",
      Urgency: "normal",
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      Authorization: `vapid t=${await vapidJwt(key, sub.endpoint)}, k=${pub}`,
    },
    body,
  });
  if (res.status === 404 || res.status === 410) return "gone";
  return res.ok ? "ok" : "fail";
}

// ---------------- 排队与发送 ----------------
// 给一批用户排队（只排开了推送的人）
export async function queuePush(env, userIds, payload) {
  const ids = [...new Set(userIds)];
  if (!ids.length) return 0;
  const now = Math.floor(Date.now() / 1000);
  const text = JSON.stringify(payload);
  let n = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    const { results } = await env.DB.prepare(
      `SELECT DISTINCT user_id FROM push_subs WHERE user_id IN (${part.map(() => "?").join(",")})`
    )
      .bind(...part)
      .all();
    if (!results.length) continue;
    await env.DB.batch(
      results.map((r) => env.DB.prepare("INSERT INTO push_queue (user_id, payload, created_at) VALUES (?, ?, ?)").bind(r.user_id, text, now))
    );
    n += results.length;
  }
  return n;
}

// 发出排队的推送，每次最多 BATCH 个浏览器；超过两天还没发出去的直接丢弃
export async function drainPush(env) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("DELETE FROM push_queue WHERE created_at < ?").bind(now - 2 * 86400).run();
  let sent = 0;
  while (sent < BATCH) {
    const job = await env.DB.prepare("SELECT * FROM push_queue ORDER BY id LIMIT 1").first();
    if (!job) break;
    await env.DB.prepare("DELETE FROM push_queue WHERE id = ?").bind(job.id).run();
    const { results: subs } = await env.DB.prepare("SELECT * FROM push_subs WHERE user_id = ?").bind(job.user_id).all();
    const payload = JSON.parse(job.payload);
    for (const s of subs) {
      sent++;
      let r = "fail";
      try {
        r = await sendOne(env, s, payload);
      } catch (e) {
        console.error("push failed", e && e.message);
      }
      if (r === "gone") await env.DB.prepare("DELETE FROM push_subs WHERE endpoint_hash = ?").bind(s.endpoint_hash).run();
    }
  }
  return sent;
}

// ---------------- 接口 ----------------
export async function pushKey(env) {
  return json({ key: (await vapid(env)).pub });
}

function checkSub(body) {
  const endpoint = String(body.endpoint || "");
  let u;
  try {
    u = new URL(endpoint);
  } catch {
    throw new HttpError(400, "推送地址不对");
  }
  if (u.protocol !== "https:" || endpoint.length > 1000 || !PUSH_HOSTS.some((h) => h.test(u.hostname)))
    throw new HttpError(400, "这个浏览器的推送服务暂不支持");
  const keys = body.keys || {};
  const p256dh = String(keys.p256dh || "");
  const auth = String(keys.auth || "");
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(auth)) throw new HttpError(400, "推送密钥不对");
  if (unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) throw new HttpError(400, "推送密钥不对");
  return { endpoint, p256dh, auth };
}

export async function pushSubscribe(request, body, env) {
  const user = await requireUser(request, env);
  const s = checkSub(body);
  const hash = await sha256(s.endpoint);
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ? AND endpoint_hash != ?").bind(user.id, hash).first();
  if (n >= MAX_SUBS) throw new HttpError(429, `每个账号最多在 ${MAX_SUBS} 个浏览器上开启推送。请先在不用的设备上关闭`);
  await env.DB.prepare(
    `INSERT INTO push_subs (endpoint_hash, user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint_hash) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`
  )
    .bind(hash, user.id, s.endpoint, s.p256dh, s.auth, today())
    .run();
  return json({ ok: true });
}

export async function pushUnsubscribe(request, body, env) {
  const user = await requireUser(request, env);
  await env.DB.prepare("DELETE FROM push_subs WHERE endpoint_hash = ? AND user_id = ?").bind(await sha256(String(body.endpoint || "")), user.id).run();
  return json({ ok: true });
}

// 给自己发一条测试推送（只发给当前这个浏览器）
export async function pushTest(request, body, env) {
  const user = await requireUser(request, env);
  const sub = await env.DB.prepare("SELECT * FROM push_subs WHERE endpoint_hash = ? AND user_id = ?")
    .bind(await sha256(String(body.endpoint || "")), user.id)
    .first();
  if (!sub) throw new HttpError(404, "这个浏览器还没有开启推送");
  const r = await sendOne(env, sub, { t: "共道文明", b: "推送已开启。你关注的道场有新文章或公告时，会在这里提醒你。", u: "/zh/notices/" });
  if (r === "gone") {
    await env.DB.prepare("DELETE FROM push_subs WHERE endpoint_hash = ?").bind(sub.endpoint_hash).run();
    throw new HttpError(410, "这个浏览器的推送已经失效，请重新开启");
  }
  if (r !== "ok") throw new HttpError(502, "推送服务暂时没有响应，请稍后再试");
  return json({ ok: true });
}
