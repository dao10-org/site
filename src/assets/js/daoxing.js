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
          (!want.constellation || c.dataset.constellation === want.constellation);
        c.hidden = !ok;
        if (ok) shown++;
      });
      $("dx-none").hidden = shown > 0;
    };
    filter.addEventListener("change", run);
  }

  // ---------------- 列表页：登记人和平台管理员的操作 ----------------
  if (document.querySelector(".daoxing") && onMain) {
    api("daoxing/mine")
      .then(manage)
      .catch(() => {}); // 没登录：什么都不显示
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

  function manage(d) {
    for (const it of d.items) {
      const card = $(it.code);
      if (!card) continue;
      const tools = card.querySelector(".rec-tools");
      tools.textContent = "";
      tools.hidden = false;
      if (it.mine || d.admin) {
        tools.appendChild(el("a", { className: "link-btn", href: "/zh/daoxing/new/?edit=" + it.code, textContent: "修改" }));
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
    const known = [...form.querySelectorAll('input[name="languages"]')].map((x) => x.value);
    form.querySelectorAll('input[name="languages"]').forEach((x) => (x.checked = s.languages.includes(x.value)));
    form.langOther.value = s.languages.filter((l) => !known.includes(l)).join(" ");
    form.querySelectorAll('input[name="dojos"]').forEach((x) => (x.checked = (s.dojos || []).includes(x.value)));
    form.constellation.value = s.constellation || "";
    form.intro.value = s.intro;
    form.open.checked = s.open !== false;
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
    form.langOther.value.split(/[,，、\s]+/).filter(Boolean).forEach((l) => languages.push(l));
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
        dojos: [...form.querySelectorAll('input[name="dojos"]:checked')].map((x) => x.value),
        constellation: form.constellation.value,
        intro: form.intro.value,
        contacts,
        open: form.open.checked,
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
        const list = await fetch("/zh/daoxing/list.json", { cache: "no-store" }).then((r) => r.json());
        const s = list.find((x) => x.code === editCode);
        if (!s) return say("没有找到道星 " + editCode + "。如果刚刚登记，请等 1–2 分钟网站更新后再来。", true);
        fill(s);
        $("dx-title").textContent = "修改道星 " + editCode;
        form.querySelector('button[type="submit"]').textContent = "保存修改";
      } else {
        addContact("邮箱", "");
      }
      form.hidden = false;
    })
    .catch(() => ($("rec-offline").hidden = false));
})();
