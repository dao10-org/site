// 账号页面：调用 dao10.org/api/*（同一域名，登录状态存在 HttpOnly Cookie 里，网页脚本读不到令牌）
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const msg = $("acc-msg");
  const say = (t, bad) => {
    msg.textContent = t || "";
    msg.classList.toggle("bad", !!bad);
  };
  let pendingUser = null;
  const namesEl = $("dojo-names");
  const dojoNames = namesEl ? JSON.parse(namesEl.textContent || "{}") : {}; // 保存好恢复码后再显示的用户
  const PNAME = { google: "谷歌", microsoft: "微软" };
  let providers = []; // 后台已开通的第三方登录
  // 微信、QQ、微博等 App 内置浏览器：谷歌和微软都不允许在里面登录
  const inApp = /MicroMessenger|QQ\/|MQQBrowser.*QQ|Weibo|DingTalk|Lark|FBAN|FBAV|Instagram|Line\//i.test(navigator.userAgent);

  // 显示/隐藏一个表单项；隐藏时禁用，免得必填校验挡住提交
  function field(id, on) {
    const el = $(id);
    el.hidden = !on;
    el.querySelectorAll("input").forEach((i) => (i.disabled = !on));
  }

  async function api(path, body) {
    const init = body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" }
      : { credentials: "same-origin" };
    const res = await fetch("/api/" + path, init);
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      /* 镜像站或离线：没有后台 */
    }
    if (!data) throw Object.assign(new Error("offline"), { offline: true });
    if (!res.ok) throw new Error(data.error || "出错了");
    return data;
  }

  const announce = (u) => document.dispatchEvent(new CustomEvent("gd-user", { detail: u }));

  function show(id) {
    ["acc-loading", "acc-guest", "acc-oauth-new", "acc-code", "acc-user"].forEach((x) => ($(x).hidden = x !== id));
  }

  function showUser(u) {
    $("acc-name").textContent = u.displayName;
    $("acc-username").textContent = u.username;
    $("acc-since").textContent = u.since;
    document.querySelector('[data-form="profile"] [name="displayName"]').value = u.displayName;
    const list = $("acc-dojo-list");
    list.textContent = "";
    u.dojos.forEach((slug) => {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = "/zh/dojos/" + encodeURIComponent(slug) + "/";
      a.textContent = dojoNames[slug] || slug;
      const m = document.createElement("a");
      m.className = "tool-btn small";
      m.href = "/zh/dojo-admin/?d=" + encodeURIComponent(slug);
      m.textContent = "管理";
      li.append(a, m);
      list.appendChild(li);
    });
    $("acc-dojos").hidden = !u.dojos.length;
    $("acc-site-stats").hidden = u.role !== "admin";
    showLogins(u);
    // 没有密码的账号（用谷歌/微软注册）：第一次设置密码不需要原密码；注销时输入用户名确认
    const hasPw = u.hasPassword !== false;
    $("acc-pw-title").textContent = hasPw ? "修改密码" : "设置密码（备用）";
    $("acc-pw-btn").textContent = hasPw ? "修改密码" : "设置密码";
    $("acc-pw-none").hidden = hasPw;
    $("acc-pw-note").hidden = !hasPw;
    field("acc-pw-old", hasPw);
    field("acc-del-pw", hasPw);
    field("acc-del-confirm", !hasPw);
    show("acc-user");
    loadSubs();
    announce(u);
  }

  // 已绑定的谷歌/微软登录
  function showLogins(u) {
    const logins = u.logins || [];
    const list = $("acc-logins");
    list.textContent = "";
    const names = providers.concat(logins.filter((p) => providers.indexOf(p) < 0));
    names.forEach((p) => {
      const li = document.createElement("li");
      const label = document.createElement("span");
      const linked = logins.indexOf(p) >= 0;
      label.textContent = (PNAME[p] || p) + "账号：" + (linked ? "已绑定" : "未绑定");
      li.appendChild(label);
      if (linked) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "tool-btn small";
        b.textContent = "解除绑定";
        b.addEventListener("click", async () => {
          if (b.dataset.sure !== "1") {
            b.dataset.sure = "1";
            b.textContent = "确定解除？再点一次";
            return;
          }
          b.disabled = true;
          try {
            showUser((await api("oauth/unlink", { provider: p })).user);
            say("已解除" + (PNAME[p] || p) + "账号绑定");
          } catch (err) {
            say(err.message, true);
            b.disabled = false;
          }
        });
        li.appendChild(b);
      } else if (providers.indexOf(p) >= 0) {
        const a = document.createElement("a");
        a.className = "tool-btn small";
        a.href = "/api/auth/" + p + "/start?mode=link";
        a.textContent = "绑定";
        li.appendChild(a);
      }
      list.appendChild(li);
    });
    $("acc-logins-box").hidden = !names.length;
  }

  function showProviders() {
    document.querySelectorAll(".oauth-btn").forEach((a) => (a.hidden = providers.indexOf(a.dataset.p) < 0));
    $("acc-oauth").hidden = !providers.length;
    $("acc-inapp").hidden = !inApp;
  }

  // 我的投稿（署名文章）
  const STATUS = { published: "已发表", scheduled: "待发布", withdrawn: "已撤回" };
  async function loadSubs() {
    const ul = $("acc-subs");
    try {
      const { items } = await api("my-submissions");
      ul.textContent = "";
      if (!items.length) {
        const li = document.createElement("li");
        li.className = "empty";
        li.textContent = "还没有投稿";
        ul.appendChild(li);
      }
      items.forEach((it) => {
        const li = document.createElement("li");
        const a = document.createElement(it.status === "withdrawn" ? "span" : "a");
        a.className = "post-title";
        a.textContent = it.title;
        if (it.status !== "withdrawn") a.href = it.url;
        const meta = document.createElement("span");
        meta.className = "meta";
        meta.textContent = STATUS[it.status] + " · " + new Date(it.publish_at * 1000).toISOString().slice(0, 10) + " ";
        li.append(a, meta);
        if (it.status !== "withdrawn") {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "tool-btn small";
          b.textContent = "撤回";
          b.addEventListener("click", async () => {
            if (b.dataset.sure !== "1") {
              b.dataset.sure = "1";
              b.textContent = "确定撤回？再点一次";
              return;
            }
            b.disabled = true;
            try {
              await api("withdraw", { id: it.id });
              say("已撤回《" + it.title + "》，网站更新后（约 1–2 分钟）文章即消失");
              loadSubs();
            } catch (err) {
              say(err.message, true);
              b.disabled = false;
            }
          });
          meta.appendChild(b);
        }
        ul.appendChild(li);
      });
    } catch (e) {
      ul.textContent = "";
    }
  }

  function showCode(code, user) {
    $("acc-code-value").textContent = code;
    $("acc-code-ok").checked = false;
    $("acc-code-done").disabled = true;
    pendingUser = user;
    show("acc-code");
    announce(user);
  }

  // 登录 / 注册 / 忘记密码 切换
  document.querySelectorAll(".tab").forEach((t) =>
    t.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((x) => x.setAttribute("aria-selected", String(x === t)));
      document.querySelectorAll("#acc-guest .acc-form").forEach((f) => (f.hidden = f.dataset.form !== t.dataset.tab));
      say("");
    })
  );

  const handlers = {
    async login(v) {
      showUser((await api("login", v)).user);
      say("已登录");
    },
    async register(v) {
      if (v.password !== v.password2) throw new Error("两次输入的密码不一样");
      delete v.password2;
      const d = await api("register", v);
      showCode(d.recoveryCode, d.user);
    },
    async recover(v) {
      const d = await api("recover", v);
      showCode(d.recoveryCode, d.user);
      say("新密码已设置。旧恢复码已作废，请保存新的。");
    },
    async profile(v) {
      showUser((await api("profile", v)).user);
      say("已保存");
    },
    async password(v, f) {
      const d = await api("password", v);
      f.reset();
      if (d.recoveryCode) {
        showCode(d.recoveryCode, d.user);
        say("密码已设置。以后也可以用用户名和密码登录。");
      } else say("密码已修改，其他设备已退出登录");
    },
    async oauthRegister(v) {
      const d = await api("oauth/register", v);
      showUser(d.user);
      say("注册完成，已登录");
    },
    async delete(v) {
      await api("delete-account", v);
      show("acc-guest");
      say("账号已永久删除");
      announce(null);
    },
  };

  document.querySelectorAll(".acc-form").forEach((f) =>
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = f.querySelector('button[type="submit"]');
      btn.disabled = true;
      say("");
      try {
        await handlers[f.dataset.form](Object.fromEntries(new FormData(f)), f);
      } catch (err) {
        say(err.offline ? "无法连接账号服务，请稍后再试" : err.message, true);
      } finally {
        btn.disabled = false;
      }
    })
  );

  $("acc-code-ok").addEventListener("change", (e) => ($("acc-code-done").disabled = !e.target.checked));
  $("acc-code-done").addEventListener("click", () => pendingUser && showUser(pendingUser));
  $("acc-code-copy").addEventListener("click", () =>
    navigator.clipboard.writeText($("acc-code-value").textContent).then(
      () => say("已复制"),
      () => say("请手动选中复制", true)
    )
  );
  $("acc-logout").addEventListener("click", async () => {
    try {
      await api("logout", {});
    } catch (e) {}
    show("acc-guest");
    say("已退出");
    announce(null);
  });

  // 从谷歌/微软跳回来时，地址里带着结果
  const params = new URLSearchParams(location.search);
  const oauth = params.get("oauth");
  const pn = PNAME[params.get("p")] || "第三方";
  const OAUTH_MSG = {
    ok: ["已登录"],
    linked: ["已绑定" + pn + "账号，以后可以直接用它登录"],
    taken: ["这个" + pn + "账号已经绑定了另一个本站账号。请先用它登录那个账号解除绑定", true],
    already: ["你已经绑定过一个" + pn + "账号。要换一个，请先解除原来的绑定", true],
    cancel: ["已取消登录", true],
    expired: ["登录超时或已失效，请再试一次", true],
    error: ["登录没有成功，请稍后再试，或用用户名和密码登录", true],
  };
  if (oauth) history.replaceState(null, "", location.pathname);

  api("me")
    .then((d) => {
      providers = d.providers || [];
      showProviders();
      if (d.user) showUser(d.user);
      else if (oauth === "new") {
        $("acc-oauth-pname").textContent = pn;
        show("acc-oauth-new");
      } else show("acc-guest");
      if (OAUTH_MSG[oauth]) say(OAUTH_MSG[oauth][0], OAUTH_MSG[oauth][1]);
    })
    .catch(() => {
      $("acc-loading").hidden = true;
      $("acc-offline").hidden = false;
    });
})();
