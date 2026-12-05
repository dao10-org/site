// 星座：星座页面上的操作（申请加入、邀请、连线、断开、离开、修改）和“我的星座”页面（发起、处理请求）
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const msg = $("rec-msg");
  const say = (t, bad) => {
    msg.textContent = t || "";
    msg.classList.toggle("bad", !!bad);
  };
  const el = (tag, props = {}, kids = []) => {
    const e = document.createElement(tag);
    Object.assign(e, props);
    kids.forEach((k) => k && e.appendChild(typeof k === "string" ? document.createTextNode(k) : k));
    return e;
  };
  const onMain = location.hostname.match(/(^|\.)dao10\.org$|^localhost$/);
  const KIND = { join: "申请加入", invite: "邀请加入", link: "连线" };

  async function api(path, body) {
    const init = body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" }
      : { credentials: "same-origin" };
    const res = await fetch("/api/" + path, init);
    let data = null;
    try {
      data = await res.json();
    } catch (e) {}
    if (!data) throw Object.assign(new Error("offline"), { offline: true });
    if (!res.ok) throw Object.assign(new Error(data.error || "出错了"), { status: res.status });
    return data;
  }

  const DONE = {
    pending: "已发出，等对方确认。",
    joined: "已加入。网站大约 1–2 分钟后更新。",
    linked: "已连线。网站大约 1–2 分钟后更新。",
    declined: "已处理。",
    saved: "已保存。网站大约 1–2 分钟后更新。",
  };
  async function act(path, body, btn) {
    if (btn) btn.disabled = true;
    say("处理中……");
    try {
      const d = await api(path, body);
      if (d.status === "rejected") return say("未通过审核：" + d.reason, true);
      say(DONE[d.status] || "已完成。网站大约 1–2 分钟后更新。");
      return d;
    } catch (err) {
      say(err.offline ? "无法连接服务，请稍后再试" : err.message, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // 一条请求：别人发来的可以同意/拒绝，自己发出的可以撤销
  function requestItem(r) {
    const what =
      r.kind === "join"
        ? `${r.from} ${r.fromName} 申请加入 ${r.code} ${r.czName}`
        : r.kind === "invite"
        ? `${r.from} ${r.fromName} 邀请 ${r.to} ${r.toName} 加入 ${r.code} ${r.czName}`
        : `${r.from} ${r.fromName} 想和 ${r.to} ${r.toName} 连线（${r.code} ${r.czName}）`;
    const li = el("li", {}, [what + "　", el("small", { className: "meta", textContent: r.date + "　" })]);
    const gone = () => li.remove();
    if (r.outgoing) {
      const c = el("button", { type: "button", className: "link-btn", textContent: "撤销" });
      c.addEventListener("click", async () => (await act("xingzuo/respond", { id: r.id, accept: false }, c)) && gone());
      li.appendChild(c);
    } else {
      const ok = el("button", { type: "button", className: "link-btn", textContent: "同意" });
      const no = el("button", { type: "button", className: "link-btn", textContent: "拒绝" });
      ok.addEventListener("click", async () => (await act("xingzuo/respond", { id: r.id, accept: true }, ok)) && gone());
      no.addEventListener("click", async () => (await act("xingzuo/respond", { id: r.id, accept: false }, no)) && gone());
      li.append(ok, " ", no);
    }
    return li;
  }

  const select = (opts) => {
    const s = el("select");
    opts.forEach(([v, t]) => s.appendChild(el("option", { value: v, textContent: t })));
    return s;
  };
  const row = (label, ...kids) => el("p", { className: "xz-row" }, [el("b", { textContent: label + "：" }), ...kids]);

  // ---------------- 星座页面 ----------------
  const dataEl = $("xz-data");
  if (dataEl && onMain) {
    const cz = JSON.parse(dataEl.textContent);
    api("xingzuo/mine")
      .then((me) => page(cz, me))
      .catch(() => {});
  }

  function page(cz, me) {
    const box = $("xz-tools");
    const memberCodes = cz.members.map((m) => m.star);
    const mineIn = me.stars.filter((s) => memberCodes.includes(s.code));
    const mineOut = me.stars.filter((s) => !memberCodes.includes(s.code));
    const linked = (a, b) => cz.links.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
    if (!me.stars.length && !me.admin) return;
    box.hidden = false;
    box.appendChild(el("h2", { textContent: "我的操作" }));

    const reqs = me.requests.filter((r) => r.code === cz.code);
    if (reqs.length) {
      box.appendChild(el("h3", { textContent: "待处理的请求" }));
      const ul = el("ul");
      reqs.forEach((r) => ul.appendChild(requestItem(r)));
      box.appendChild(ul);
    }

    if (mineOut.length) {
      const s = select(mineOut.map((x) => [x.code, x.code + " " + x.name]));
      const b = el("button", { type: "button", className: "link-btn", textContent: "申请加入" });
      b.addEventListener("click", () => act("xingzuo/request", { code: cz.code, kind: "join", from: s.value }, b));
      box.appendChild(row("申请加入本星座", s, " ", b, el("small", { className: "meta", textContent: "　任何一个成员道星同意即可" })));
    }

    if (mineIn.length) {
      const from = () => select(mineIn.map((x) => [x.code, x.code + " " + x.name]));
      // 连线
      const f1 = from();
      const others = cz.members.map((m) => m.star);
      const to1 = select(others.map((c) => [c, c]));
      const b1 = el("button", { type: "button", className: "link-btn", textContent: "请求连线" });
      b1.addEventListener("click", () => {
        if (f1.value === to1.value) return say("不能和自己连线", true);
        if (linked(f1.value, to1.value)) return say("已经连上了", true);
        act("xingzuo/request", { code: cz.code, kind: "link", from: f1.value, to: to1.value }, b1);
      });
      box.appendChild(row("连线", f1, " → ", to1, " ", b1, el("small", { className: "meta", textContent: "　对方确认后才会出现" })));

      // 邀请
      const f2 = from();
      const to2 = el("input", { placeholder: "道星编号，如 S-0012", size: 14 });
      const b2 = el("button", { type: "button", className: "link-btn", textContent: "邀请" });
      b2.addEventListener("click", () => act("xingzuo/request", { code: cz.code, kind: "invite", from: f2.value, to: to2.value.trim().toUpperCase() }, b2));
      box.appendChild(row("邀请道星加入", f2, " 邀请 ", to2, " ", b2));

      // 断开连线
      document.querySelectorAll(".xz-links li").forEach((li) => {
        const a = li.dataset.a, b = li.dataset.b;
        if (!mineIn.some((x) => x.code === a || x.code === b) && !me.admin) return;
        const u = el("button", { type: "button", className: "link-btn", textContent: "断开" });
        u.addEventListener("click", async () => (await act("xingzuo/unlink", { code: cz.code, a, b }, u)) && li.remove());
        li.append(" ", u);
      });

      // 离开
      mineIn.forEach((x) => {
        const l = el("button", { type: "button", className: "link-btn bad", textContent: "离开星座" });
        let armed = false;
        l.addEventListener("click", () => {
          if (!armed) {
            armed = true;
            l.textContent = "再点一次确认离开";
            return setTimeout(() => ((armed = false), (l.textContent = "离开星座")), 4000);
          }
          act("xingzuo/leave", { code: cz.code, star: x.code }, l);
        });
        box.appendChild(row(x.code + " " + x.name, l, el("small", { className: "meta", textContent: "　它的连线会一并去掉" })));
      });
    }

    // 修改名称和介绍：发起的道星还在时由它改；它离开后任何成员都可以
    const founderIn = memberCodes.includes(cz.founder);
    const canEdit = me.admin || (founderIn ? mineIn.some((x) => x.code === cz.founder) : mineIn.length > 0);
    if (canEdit) {
      const d = el("details", { className: "howto" }, [el("summary", { textContent: "修改星座名称和介绍" })]);
      const name = el("input", { value: cz.name, maxLength: 20 });
      const intro = el("textarea", { value: cz.intro, rows: 4, maxLength: 500 });
      const b = el("button", { type: "button", className: "btn", textContent: "保存" });
      b.addEventListener("click", () => act("xingzuo/edit", { code: cz.code, name: name.value, intro: intro.value }, b));
      d.append(el("label", {}, ["名称 ", name]), el("label", {}, ["介绍 ", intro]), b);
      d.querySelectorAll("label").forEach((x) => (x.style.display = "block"));
      box.appendChild(d);
    }

    if (me.admin) {
      const rm = el("button", { type: "button", className: "link-btn bad", textContent: "平台移除本星座" });
      let armed = false;
      rm.addEventListener("click", () => {
        if (!armed) {
          armed = true;
          rm.textContent = "再点一次确认移除";
          return setTimeout(() => ((armed = false), (rm.textContent = "平台移除本星座")), 4000);
        }
        act("xingzuo/remove", { code: cz.code }, rm);
      });
      box.appendChild(row("平台管理员", rm));
    }
  }

  // ---------------- 我的星座页面 ----------------
  const form = $("xz-form");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    btn.textContent = "AI 审核中，约 10–40 秒……";
    const d = await act("xingzuo/create", { star: form.star.value, name: form.name.value, intro: form.intro.value, agree: form.agree.checked }, btn);
    btn.textContent = "发起星座";
    if (d && d.code) {
      form.reset();
      const r = $("rec-result");
      r.className = "notice result ok";
      r.textContent = "";
      r.append(
        el("h2", { textContent: "已发起，编号 " + d.code }),
        el("p", { textContent: "网站大约 1–2 分钟后更新。之后可以在星座页面邀请别的道星、和它们连线：" }),
        el("p", {}, [el("a", { href: d.url, textContent: "打开星座页面" })])
      );
      r.hidden = false;
    }
  });

  api("me")
    .then(async (d) => {
      if (!d.user) return ($("rec-guest").hidden = false);
      const me = await api("xingzuo/mine");
      if (me.requests.length) {
        const sec = $("xz-requests");
        const ul = el("ul");
        me.requests.forEach((r) => ul.appendChild(requestItem(r)));
        sec.querySelector("div").appendChild(ul);
        sec.hidden = false;
      }
      if (me.memberships.length) {
        const sec = $("xz-mine");
        me.memberships.forEach((m) =>
          sec.querySelector("ul").appendChild(
            el("li", {}, [el("a", { href: "/zh/dojos/gongsheng/xingzuo/" + m.code + "/", textContent: m.code + " " + m.name }), `（${m.star}${m.founder ? "，发起" : ""}）`])
          )
        );
        sec.hidden = false;
      }
      if (!me.stars.length) return ($("xz-nostar").hidden = false);
      me.stars.forEach((s) => form.star.appendChild(el("option", { value: s.code, textContent: s.code + " " + s.name })));
      form.hidden = false;
    })
    .catch(() => ($("rec-offline").hidden = false));
})();
