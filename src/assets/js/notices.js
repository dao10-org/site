// 通知页：站内通知列表、浏览器推送开关、订阅源地址、我关注的道场
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const msg = $("nt-msg");
  const say = (t, bad) => {
    msg.textContent = t || "";
    msg.classList.toggle("bad", !!bad);
  };
  const names = JSON.parse(($("dojo-names") || {}).textContent || "{}");
  const el = (tag, props, kids) => {
    const e = Object.assign(document.createElement(tag), props || {});
    (kids || []).forEach((k) => k && e.append(k));
    return e;
  };

  async function api(path, body) {
    const init = body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" }
      : { credentials: "same-origin" };
    const res = await fetch("/api/" + path, init);
    const data = await res.json().catch(() => null);
    if (!data) throw Object.assign(new Error("offline"), { offline: true });
    if (!res.ok) throw new Error(data.error || "出错了");
    return data;
  }

  const show = (id) => ["nt-loading", "nt-guest", "nt-main"].forEach((x) => ($(x).hidden = x !== id));
  const when = (t) => {
    const d = new Date(t);
    const days = Math.floor((Date.now() - t) / 86400000);
    if (days < 1) return "今天 " + d.toTimeString().slice(0, 5);
    if (days < 2) return "昨天";
    return d.toISOString().slice(0, 10);
  };
  const KIND = { post: "新文章", notice: "公告", note: "提醒" };

  // ---------------- 通知列表 ----------------
  async function loadList() {
    const { items, seen } = await api("notifications");
    const ul = $("nt-list");
    ul.textContent = "";
    $("nt-empty").hidden = items.length > 0;
    for (const it of items) {
      const title = el(it.url ? "a" : "span", { textContent: it.title });
      if (it.url) title.href = it.url;
      const li = el("li", { className: it.time > seen ? "new" : "" }, [
        el("span", { className: "n-kind", textContent: (it.dojoName ? it.dojoName + " · " : "") + KIND[it.kind] }),
        title,
        el("time", { textContent: when(it.time) }),
        it.kind === "notice" && it.audience === "members" ? el("small", { className: "meta", textContent: " （只给成员）" }) : null,
        it.body ? el("span", { className: "n-body", textContent: it.body }) : null,
      ]);
      ul.appendChild(li);
    }
    // 打开这一页就算看过了
    if (items.some((it) => it.time > seen)) {
      api("notifications/seen", {})
        .then(() => {
          const b = document.querySelector(".bell-n");
          if (b) b.hidden = true;
        })
        .catch(() => {});
    }
  }

  // ---------------- 我关注的道场、订阅源 ----------------
  function renderFollows(u) {
    const ul = $("nt-follows");
    ul.textContent = "";
    const slugs = [...new Set([...(u.follows || []), ...(u.memberOf || [])])];
    if (!slugs.length) ul.appendChild(el("li", { className: "empty", textContent: "还没有关注任何道场。" }));
    for (const slug of slugs) {
      const member = (u.memberOf || []).includes(slug);
      const following = (u.follows || []).includes(slug);
      const li = el("li", {}, [
        el("span", {}, [el("a", { href: "/zh/dojos/" + encodeURIComponent(slug) + "/", textContent: names[slug] || slug }), member ? el("small", { className: "meta", textContent: " · 成员" }) : null]),
      ]);
      if (following) {
        const b = el("button", { type: "button", className: "tool-btn small", textContent: "取消关注" });
        b.addEventListener("click", async () => {
          b.disabled = true;
          try {
            await api("follow", { slug, on: false });
            u.follows = u.follows.filter((s) => s !== slug);
            renderFollows(u);
            say("已取消关注" + (names[slug] || slug));
          } catch (e) {
            say(e.message, true);
            b.disabled = false;
          }
        });
        li.appendChild(b);
      }
      ul.appendChild(li);
    }
    // 订阅源：列出所有道场（订阅源不需要登录，也不需要关注）
    const feeds = $("nt-feeds");
    feeds.textContent = "";
    for (const slug of Object.keys(names)) {
      const href = location.origin + "/api/feed/" + slug + ".xml";
      const copy = el("button", { type: "button", className: "tool-btn small", textContent: "复制地址" });
      copy.addEventListener("click", () =>
        navigator.clipboard.writeText(href).then(
          () => say("已复制：" + href),
          () => say("请手动复制：" + href, true)
        )
      );
      feeds.appendChild(el("li", {}, [el("span", {}, [names[slug] + "：", el("a", { href, textContent: href })]), copy]));
    }
  }

  // ---------------- 浏览器推送 ----------------
  const ua = navigator.userAgent;
  const inApp = /MicroMessenger|QQ\/|Weibo|DingTalk/i.test(ua);
  const isIos = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  let currentSub = null;

  const b64ToBytes = (s) => {
    const raw = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  };

  function pushUi(state, note) {
    $("nt-push-on").hidden = state !== "off";
    $("nt-push-off").hidden = state !== "on";
    $("nt-push-test").hidden = state !== "on";
    $("nt-push-state").textContent = note || "";
  }

  async function initPush() {
    if (inApp) return pushUi("none", "你现在是在微信、QQ 等 App 里打开的网页，不能开启推送。请用浏览器打开本页。");
    if (!supported) {
      if (isIos && !standalone) return pushUi("none", "苹果手机要先把本站“添加到主屏幕”，再从主屏幕的图标打开本页，才能开启推送。");
      return pushUi("none", "这个浏览器不支持推送。可以用站内通知或订阅源。");
    }
    if (Notification.permission === "denied") return pushUi("none", "你之前拒绝了本站的通知。要开启，请在浏览器的网站设置里，把本站的“通知”改为允许，再刷新本页。");
    const reg = await navigator.serviceWorker.getRegistration("/");
    currentSub = reg ? await reg.pushManager.getSubscription() : null;
    if (currentSub) {
      // 重新告诉后台一次（例如换了账号登录）
      await api("push/subscribe", currentSub.toJSON()).catch(() => {});
      pushUi("on", "这个浏览器已开启推送。");
    } else pushUi("off", "这个浏览器还没有开启推送。");
  }

  $("nt-push-on").addEventListener("click", async (e) => {
    const btn = e.target;
    btn.disabled = true;
    say("");
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") throw new Error("没有得到通知权限。浏览器弹出询问时，请选“允许”");
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;
      const { key } = await api("push/key");
      currentSub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) }));
      await api("push/subscribe", currentSub.toJSON());
      pushUi("on", "这个浏览器已开启推送。");
      say("已开启。可以点“发一条测试”看看能不能收到。");
    } catch (err) {
      say(err.offline ? "无法连接服务，请稍后再试" : err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  $("nt-push-test").addEventListener("click", async (e) => {
    const btn = e.target;
    btn.disabled = true;
    try {
      await api("push/test", { endpoint: currentSub.endpoint });
      say("已发出。几秒钟内应该会弹出一条通知；没有的话，请检查系统设置里是否允许这个浏览器发通知。");
    } catch (err) {
      say(err.message, true);
      if (/失效/.test(err.message)) pushUi("off", "这个浏览器的推送已失效，请重新开启。");
    } finally {
      btn.disabled = false;
    }
  });

  $("nt-push-off").addEventListener("click", async () => {
    try {
      if (currentSub) {
        await api("push/unsubscribe", { endpoint: currentSub.endpoint }).catch(() => {});
        await currentSub.unsubscribe();
      }
      currentSub = null;
      pushUi("off", "这个浏览器已关闭推送。");
      say("已关闭");
    } catch (err) {
      say(err.message, true);
    }
  });

  // ---------------- 开始 ----------------
  if (location.hostname !== "dao10.org" && location.hostname !== "localhost") {
    $("nt-loading").hidden = true;
    $("nt-offline").hidden = false;
    return;
  }
  api("me")
    .then(async (d) => {
      if (!d.user) return show("nt-guest");
      show("nt-main");
      renderFollows(d.user);
      // 等我处理的加入申请（我管理的道场、我登记的道星）
      if (d.user.toHandle) {
        const p = $("nt-handle");
        p.hidden = false;
        p.textContent = "有 " + d.user.toHandle + " 个加入申请等你处理：";
        (d.user.dojos || []).forEach((s) => p.append(el("a", { href: "/zh/dojo-admin/?d=" + encodeURIComponent(s) + "#members", textContent: (names[s] || s) + "（管理道场 → 成员）" }), " "));
        p.append(el("a", { href: "/zh/dojos/gongsheng/daoxing/", textContent: "我登记的道星" }));
      }
      await loadList();
      await initPush().catch(() => pushUi("none", "推送状态读取失败，请刷新再试。"));
    })
    .catch(() => {
      $("nt-loading").hidden = true;
      $("nt-offline").hidden = false;
    });
})();
