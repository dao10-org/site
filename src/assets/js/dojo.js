// 道场首页：站内留言表单；本道场管理员看到“管理本道场”入口
(function () {
  "use strict";
  const live = location.hostname === "dao10.org" || location.hostname === "localhost";

  // 管理入口：app.js 查询登录状态后发出 gd-me 事件
  const manage = document.getElementById("dojo-manage");
  const showManage = (u) => {
    if (manage && u && (u.dojos || []).includes(manage.dataset.slug)) manage.hidden = false;
  };
  if (window.gdUser) showManage(window.gdUser);
  document.addEventListener("gd-me", (e) => showManage(e.detail));

  // ---------------- 关注 / 申请加入 ----------------
  const $ = (id) => document.getElementById(id);
  const bar = $("dojo-follow");
  async function api(path, body) {
    const init = body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" }
      : { credentials: "same-origin" };
    const res = await fetch("/api/" + path, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "出错了，请稍后再试");
    return data;
  }
  if (bar && live) {
    const slug = bar.dataset.slug;
    const name = bar.dataset.name;
    const fBtn = $("df-follow"), jBtn = $("df-join"), state = $("df-state"), form = $("df-join-form"), out = $("df-msg");
    const tell = (t, bad) => {
      out.textContent = "";
      out.classList.toggle("bad", !!bad);
      if (t instanceof Node) out.append(t);
      else out.textContent = t || "";
    };
    let user = null;
    const render = () => {
      bar.hidden = false;
      if (!user) {
        fBtn.textContent = "关注";
        fBtn.classList.remove("on");
        jBtn.hidden = false;
        jBtn.textContent = "申请加入";
        state.textContent = "需要先登录";
        return;
      }
      const following = (user.follows || []).includes(slug);
      fBtn.textContent = following ? "已关注 ✓" : "关注";
      fBtn.classList.toggle("on", following);
      fBtn.title = following ? "点一下取消关注" : "有新文章和公告时提醒你";
      const member = (user.memberOf || []).includes(slug);
      const admin = (user.dojos || []).includes(slug);
      const pending = (user.pending || []).some((p) => p.kind === "dojo" && p.target === slug);
      jBtn.hidden = member;
      jBtn.textContent = pending ? "取消申请" : "申请加入";
      state.textContent = admin ? "你是本道场的管理员" : member ? "你是本道场的成员" : pending ? "已申请加入，等待道场同意" : "";
      if (member && !admin && !state.querySelector("button")) {
        const quit = document.createElement("button");
        quit.type = "button";
        quit.className = "tool-btn small";
        quit.textContent = "退出";
        quit.addEventListener("click", async () => {
          if (quit.dataset.sure !== "1") {
            quit.dataset.sure = "1";
            quit.textContent = "确定退出？再点一次";
            return;
          }
          try {
            await api("join/leave", { kind: "dojo", target: slug });
            user.memberOf = user.memberOf.filter((s) => s !== slug);
            tell("已退出" + name);
            render();
          } catch (e) {
            tell(e.message, true);
          }
        });
        state.append(" ", quit);
      }
    };
    const toLogin = () => (location.href = "/zh/account/");
    fBtn.addEventListener("click", async () => {
      if (!user) return toLogin();
      const on = !(user.follows || []).includes(slug);
      fBtn.disabled = true;
      try {
        await api("follow", { slug, on });
        user.follows = on ? [...(user.follows || []), slug] : user.follows.filter((s) => s !== slug);
        tell(on ? "已关注。有新文章和公告时，页面右上角的“通知”会提醒你。" : "已取消关注");
        render();
      } catch (e) {
        tell(e.message, true);
      } finally {
        fBtn.disabled = false;
      }
    });
    jBtn.addEventListener("click", async () => {
      if (!user) return toLogin();
      const pending = (user.pending || []).some((p) => p.kind === "dojo" && p.target === slug);
      if (pending) {
        try {
          await api("join/cancel", { kind: "dojo", target: slug });
          user.pending = user.pending.filter((p) => !(p.kind === "dojo" && p.target === slug));
          tell("已取消申请");
          render();
        } catch (e) {
          tell(e.message, true);
        }
        return;
      }
      form.hidden = !form.hidden;
    });
    $("df-join-cancel").addEventListener("click", () => (form.hidden = true));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        await api("join", { kind: "dojo", target: slug, note: form.elements.note.value });
        user.pending = [...(user.pending || []), { kind: "dojo", target: slug }];
        form.reset();
        form.hidden = true;
        // 有道星的道场（例如共生之道）：顺便提示可以加入一个道星
        const stars = $("stars");
        if (stars) {
          const f = document.createDocumentFragment();
          f.append("已提交申请，等道场管理员同意后会通知你。你也可以加入一个");
          const a = document.createElement("a");
          a.href = "/zh/dojos/gongsheng/daoxing/";
          a.textContent = "道星";
          f.append(a, "（三到七人的小团体），在道星页面点“申请加入”。");
          tell(f);
        } else tell("已提交申请，等道场管理员同意后会通知你。");
        render();
      } catch (err) {
        tell(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });
    const onMe = (u) => {
      user = u;
      render();
    };
    if (window.gdUser !== undefined) onMe(window.gdUser);
    document.addEventListener("gd-me", (e) => onMe(e.detail));
  }

  // ---------------- 公告 ----------------
  const nl = $("dn-list");
  if (nl && bar && live) {
    api("notices?d=" + encodeURIComponent(bar.dataset.slug))
      .then(({ items }) => {
        if (!items.length) return;
        nl.textContent = "";
        for (const it of items) {
          const div = document.createElement("div");
          div.className = "notice-item";
          div.id = "notice-" + it.id;
          const h = document.createElement("h3");
          h.textContent = it.title;
          const t = document.createElement("small");
          t.className = "meta";
          t.textContent = new Date(it.time).toISOString().slice(0, 10);
          div.append(h, t);
          if (it.body) {
            const p = document.createElement("p");
            p.textContent = it.body;
            div.appendChild(p);
          }
          nl.appendChild(div);
        }
        if (location.hash.startsWith("#notice-")) {
          const target = document.getElementById(location.hash.slice(1));
          if (target) target.scrollIntoView();
        }
        if (window.gdConvert && localStorage.getItem("gd-script") === "t") window.gdConvert(nl);
      })
      .catch(() => {});
  }

  // 站内留言
  const box = document.getElementById("dojo-relay");
  if (!box) return;
  const form = box.querySelector("form");
  if (!live) {
    form.hidden = true;
    box.querySelector(".relay-offline").hidden = false;
    return;
  }
  const msg = form.querySelector(".acc-msg");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button");
    btn.disabled = true;
    msg.classList.remove("bad");
    msg.textContent = "正在发送……";
    try {
      const res = await fetch("/api/dojo/message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ slug: box.dataset.slug, body: form.elements.body.value, contact: form.elements.contact.value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "发送失败，请稍后再试");
      form.reset();
      msg.textContent = "已送达道场。谢谢！";
    } catch (err) {
      msg.textContent = err.message;
      msg.classList.add("bad");
    } finally {
      btn.disabled = false;
    }
  });
})();
