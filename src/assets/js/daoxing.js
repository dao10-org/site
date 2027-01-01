// 道星：列表页（筛选、复制、登记人修改和撤回、平台管理员移除）和登记表单页（新登记 / ?edit=S-0001 修改）
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const msg = $("rec-msg");
  const say = (t, bad) => {
    if (!msg) return;
    msg.textContent = t || "";
    msg.classList.toggle("bad", !!bad);
  };
  const el = (tag, props = {}, kids = []) => {
    const e = document.createElement(tag);
    Object.assign(e, props);
    kids.forEach((k) => e.appendChild(typeof k === "string" ? document.createTextNode(k) : k));
    return e;
  };
  const onMain = location.hostname.match(/(^|\.)dao10\.org$|^localhost$/);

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

  // ---------------- 复制（微信号、视频号名称等） ----------------
  document.querySelectorAll("[data-copytext]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copytext);
        btn.textContent = "已复制";
      } catch (e) {
        btn.textContent = "请长按选中复制";
      }
      setTimeout(() => (btn.textContent = "复制"), 2000);
    })
  );

  // ---------------- 筛选 ----------------
  const filter = $("dx-filter");
  if (filter) {
    const run = () => {
      const want = {};
      filter.querySelectorAll("select").forEach((s) => (want[s.dataset.k] = s.value));
      let shown = 0;
      document.querySelectorAll(".dx").forEach((c) => {
        const ok =
          (!want.form || c.dataset.form === want.form) &&
          (!want.country || c.dataset.country === want.country) &&
          (!want.lang || c.dataset.lang.includes("|" + want.lang + "|")) &&
          (!want.constellation || c.dataset.constellation.includes("|" + want.constellation + "|"));
        c.hidden = !ok;
        if (ok) shown++;
      });
      $("dx-none").hidden = shown > 0;
    };
    filter.addEventListener("change", run);
  }

  // ---------------- 列表页：登记人和平台管理员的操作 ----------------
  if (document.querySelector(".daoxing") && onMain) {
    refresh(); // 没登录：什么都不显示
    sizes();
  }

  // 人数（公开，只有人数）：不足三人显示“筹备中”
  function sizes() {
    api("daoxing/status")
      .then((d) => {
        for (const [code, s] of Object.entries(d.stars || {})) {
          const b = document.querySelector('.dx[data-code="' + code + '"] .dx-size');
          if (!b) continue;
          b.textContent = s.forming ? "筹备中 · " + s.members + " 人" : s.members + " 人";
          b.classList.toggle("muted", !!s.forming);
          b.hidden = false;
        }
      })
      .catch(() => {});
  }

  function twice(btn, label, run) {
    let armed = false;
    btn.addEventListener("click", () => {
      if (!armed) {
        armed = true;
        btn.textContent = "再点一次确认" + label;
        setTimeout(() => {
          armed = false;
          btn.textContent = label;
        }, 4000);
        return;
      }
      run();
    });
  }

  async function act(body, card) {
    try {
      await api("daoxing/action", body);
      say("已完成。网站大约 1–2 分钟后更新。");
      card.hidden = true;
    } catch (err) {
      say(err.offline ? "无法连接服务，请稍后再试" : err.message, true);
    }
  }

  // ---------------- 加入道星 ----------------
  // 登录用户：申请加入 / 取消申请 / 退出；登记人：处理申请、移出成员
  function joinTools(d) {
    const stars = d.stars || {};
    document.querySelectorAll(".dx[data-code]").forEach((card) => {
      const code = card.dataset.code;
      const box = card.querySelector(".dx-join");
      if (!box) return;
      box.textContent = "";
      box.hidden = false;
      const mine = stars[code];
      if (mine) {
        // 我是登记人
        box.appendChild(el("p", { className: "dx-meta", textContent: "你是这个道星的登记人。" }));
        if (mine.requests.length) {
          box.appendChild(el("p", { className: "dx-meta" }, [el("strong", { textContent: "加入申请（" + mine.requests.length + "）" })]));
          const ul = el("ul", { className: "req-list" });
          for (const r of mine.requests) {
            const li = el("li", {}, [el("strong", { textContent: r.displayName }), " · " + r.date + " "]);
            for (const [label, accept] of [["同意", true], ["不同意", false]]) {
              const b = el("button", { type: "button", className: "link-btn", textContent: label });
              b.addEventListener("click", async () => {
                b.disabled = true;
                try {
                  await api("join/respond", { kind: "star", target: code, username: r.username, accept });
                  say(accept ? r.displayName + " 已加入 " + code : "已婉拒");
                  refresh();
                } catch (err) {
                  say(err.message, true);
                  b.disabled = false;
                }
              });
              li.appendChild(b);
            }
            if (r.note) li.appendChild(el("span", { className: "req-note", textContent: "“" + r.note + "”" }));
            ul.appendChild(li);
          }
          box.appendChild(ul);
        }
        const n = mine.members.length + 1;
        const p = el("p", { className: "dx-meta", textContent: "在平台上的成员：你" + (mine.members.length ? "、" : "") });
        mine.members.forEach((m, i) => {
          p.appendChild(document.createTextNode(m.displayName + " "));
          const rm = el("button", { type: "button", className: "link-btn", textContent: "移出" });
          twice(rm, "移出", async () => {
            try {
              await api("join/remove", { target: code, username: m.username });
              say("已移出");
              refresh();
            } catch (err) {
              say(err.message, true);
            }
          });
          p.appendChild(rm);
          if (i < mine.members.length - 1) p.appendChild(document.createTextNode("、"));
        });
        p.appendChild(document.createTextNode("（共 " + n + " 人" + (n >= 7 ? "，已到七人，道星原则上不超过七人，可以考虑分出新的道星" : "") + "）"));
        box.appendChild(p);
        box.appendChild(el("p", { className: "dx-meta", textContent: "成员名单只有你看得到，不公开。" }));
        return;
      }
      if ((d.joined || []).includes(code)) {
        const quit = el("button", { type: "button", className: "link-btn", textContent: "退出" });
        twice(quit, "退出", async () => {
          try {
            await api("join/leave", { kind: "star", target: code });
            say("已退出 " + code);
            refresh();
          } catch (err) {
            say(err.message, true);
          }
        });
        box.appendChild(el("p", { className: "dx-meta" }, ["你是这个道星的成员。", quit]));
        return;
      }
      if ((d.pending || []).includes(code)) {
        const cancel = el("button", { type: "button", className: "link-btn", textContent: "取消申请" });
        cancel.addEventListener("click", async () => {
          try {
            await api("join/cancel", { kind: "star", target: code });
            say("已取消申请");
            refresh();
          } catch (err) {
            say(err.message, true);
          }
        });
        box.appendChild(el("p", { className: "dx-meta" }, ["已申请加入，等登记人同意。", cancel]));
        return;
      }
      if (card.dataset.open !== "1") return (box.hidden = true);
      const btn = el("button", { type: "button", className: "tool-btn small", textContent: "申请加入" });
      const form = el("form", { className: "acc-form", hidden: true });
      const input = el("input", { name: "note", maxLength: 200, placeholder: "想对他们说的话（可选）", autocomplete: "off" });
      const submit = el("button", { type: "submit", className: "tool-btn small", textContent: "提交申请" });
      form.append(input, submit);
      btn.addEventListener("click", () => (form.hidden = !form.hidden));
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        submit.disabled = true;
        try {
          await api("join", { kind: "star", target: code, note: input.value });
          say("已申请加入 " + code + "，登记人同意后会通知你。");
          refresh();
        } catch (err) {
          say(err.message, true);
          submit.disabled = false;
        }
      });
      box.append(btn, form);
    });
  }
  function refresh() {
    return api("daoxing/mine")
      .then((d) => {
        manage(d);
        joinTools(d);
      })
      .catch(() => {});
  }

  function manage(d) {
    for (const it of d.items) {
      const card = $(it.code);
      if (!card) continue;
      const tools = card.querySelector(".rec-tools");
      tools.textContent = "";
      tools.hidden = false;
      if (it.mine || d.admin) {
        tools.appendChild(el("a", { className: "link-btn", href: "/zh/dojos/gongsheng/daoxing/new/?edit=" + it.code, textContent: "修改" }));
        const wd = el("button", { type: "button", className: "link-btn", textContent: "撤回" });
        twice(wd, "撤回", () => act({ code: it.code, action: "withdraw" }, card));
        tools.appendChild(wd);
      }
      if (d.admin && !it.mine) {
        const rm = el("button", { type: "button", className: "link-btn bad", textContent: "平台移除" });
        twice(rm, "平台移除", () => act({ code: it.code, action: "remove" }, card));
        tools.appendChild(rm);
      }
    }
  }

  // ---------------- 登记表单 ----------------
  const form = $("dx-form");
  if (!form) return;
  const result = $("rec-result");
  const box$ = $("dx-contacts");
  const editCode = (new URLSearchParams(location.search).get("edit") || "").toUpperCase();

  function addContact(label, value) {
    const row = el("div", { className: "dx-contact" }, [
      el("input", { className: "dx-label", placeholder: "例如 邮箱、Telegram", maxLength: 20, value: label || "", size: 12 }),
      el("input", { className: "dx-value", placeholder: "邮箱、账号名或网址", maxLength: 200, value: value || "" }),
    ]);
    row.firstChild.setAttribute("list", "dx-labels");
    const rm = el("button", { type: "button", className: "link-btn", textContent: "删除" });
    rm.addEventListener("click", () => row.remove());
    row.appendChild(rm);
    box$.appendChild(row);
  }
  $("dx-add").addEventListener("click", () => addContact());

  function fill(s) {
    form.name.value = s.name;
    form.form.value = s.form;
    form.country.value = s.country || "";
    form.city.value = s.city || "";
    form.querySelectorAll('input[name="languages"]').forEach((x) => (x.checked = s.languages.includes(x.value)));
    form.intro.value = s.intro;
    form.open.checked = s.open !== false;
    form.visit.checked = s.visit === true;
    box$.textContent = "";
    (s.contacts.length ? s.contacts : [{}]).forEach((c) => addContact(c.label, c.value));
  }

  function box(kind, title, lines) {
    result.textContent = "";
    result.className = "notice result " + kind;
    result.appendChild(el("h2", { textContent: title }));
    lines.forEach((l) => result.appendChild(l));
    result.hidden = false;
    result.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  const p = (text) => el("p", { textContent: text });
  const a = (href, text) => el("p", {}, [el("a", { href, textContent: text })]);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    const languages = [...form.querySelectorAll('input[name="languages"]:checked')].map((x) => x.value);
    const contacts = [...box$.querySelectorAll(".dx-contact")]
      .map((r) => ({ label: r.querySelector(".dx-label").value.trim(), value: r.querySelector(".dx-value").value.trim() }))
      .filter((c) => c.value);
    if (!languages.length) return say("请至少选择一种常用语言", true);
    if (!contacts.length) return say("请至少留一种公开的联系方式", true);
    if (form.form.value !== "online" && !form.country.value.trim()) return say("有线下聚会的道星，请填写所在的国家或地区", true);
    btn.disabled = true;
    btn.textContent = "AI 审核中，约 10–40 秒……";
    say("");
    result.hidden = true;
    try {
      const d = await api("daoxing", {
        code: editCode || undefined,
        name: form.name.value,
        form: form.form.value,
        country: form.country.value,
        city: form.city.value,
        languages,
        xingzuo: (!editCode && form.xingzuo && form.xingzuo.value) || undefined,
        intro: form.intro.value,
        contacts,
        open: form.open.checked,
        visit: form.visit.checked,
        agree: form.agree.checked,
      });
      if (d.status === "rejected") {
        box("bad", "未通过审核", [p("AI 的理由：" + d.reason), p("没有登记，也没有保存。可以修改后重新提交；如果你认为判断有误，可以写信到 report@dao10.org。")]);
      } else {
        if (!editCode) {
          form.reset();
          box$.textContent = "";
          addContact();
        }
        box("ok", editCode ? "已保存修改" : "已登记，编号 " + d.code, [
          p("网站正在更新，大约 1–2 分钟后可以看到："),
          a(d.url, "查看这个道星"),
          ...(d.xingzuo
            ? [p(d.xingzuo.error ? "申请加入星座 " + d.xingzuo.code + " 没有成功：" + d.xingzuo.error : "已申请加入星座 " + d.xingzuo.code + "，等星座里的道星同意。")]
            : []),
          p("成员不足三人时，道星显示为“筹备中”。请邀请成员在平台上申请加入你们的道星。"),
          p("以后可以在“道星”页面修改或撤回（登录后，卡片下方会出现按钮）。"),
        ]);
      }
    } catch (err) {
      say(err.offline ? "无法连接服务，请稍后再试" : err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = editCode ? "保存修改" : "提交登记";
    }
  });

  api("me")
    .then(async (d) => {
      if (!d.user) return ($("rec-guest").hidden = false);
      if (editCode) {
        const list = await fetch("/zh/dojos/gongsheng/daoxing/list.json", { cache: "no-store" }).then((r) => r.json());
        const s = list.find((x) => x.code === editCode);
        if (!s) return say("没有找到道星 " + editCode + "。如果刚刚登记，请等 1–2 分钟网站更新后再来。", true);
        fill(s);
        document.querySelector("h1").textContent = "修改道星 " + editCode;
        if ($("dx-cz")) $("dx-cz").hidden = true; // 星座在星座页面管理
        form.querySelector('button[type="submit"]').textContent = "保存修改";
      } else {
        addContact("邮箱", "");
      }
      form.hidden = false;
    })
    .catch(() => ($("rec-offline").hidden = false));
})();
