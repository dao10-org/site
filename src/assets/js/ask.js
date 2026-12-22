// 理一理：对话只放在这个网页的内存里，不写入浏览器存储
(() => {
  const $ = (id) => document.getElementById(id);
  const form = $("ask-form");
  if (!form) return;
  const log = $("ask-log"), msg = $("ask-msg"), help = $("ask-help"), eg = $("ask-eg");
  if (!/^(dao10\.org|localhost)$/.test(location.hostname)) {
    form.hidden = eg.hidden = true;
    $("ask-offline").hidden = false;
    return;
  }
  // 和后台 ask.js 的 CRISIS_RE 相同（有测试核对）：点发送就马上显示求助电话，不等回答
  const CRISIS_RE =
    /自[杀殺]|[轻輕]生|不想活|活不下去|活不了了|[结結]束(自己的?)?生命|想死(?!你)|去死|死了算了|割腕|跳[楼樓]|[带帶]着?(孩子|他|她)一起(死|走)|同[归歸]于[尽盡]|同歸於盡|[杀殺]了?(他|她|孩子|自己|我自己|全家)|自[残殘]|suicid|kill (myself|him|her|them)|end my life|want to die/i;
  let messages = [];
  let used = []; // 已经引用过的句子，不重复
  let run = 0; // 清空以后，还在路上的回答不再显示

  // 全部用 textContent，不会执行回答里的任何代码
  function bubble(role, text, articles, quote) {
    const box = document.createElement("div");
    box.className = "ask-b " + role;
    const who = document.createElement("small");
    who.textContent = role === "user" ? "你" : "理一理 · 人工智能";
    const head = document.createElement("div");
    head.className = "ask-head";
    head.append(who);
    // “听”放在回答最上面：想听的人不用先看完文字
    if (role !== "user" && window.gdSpeak) head.append(window.gdSpeak.button(() => [...text.split(/\n+/), ...(quote ? [quote.text] : [])]));
    box.append(head);
    text.split(/\n+/).forEach((t) => {
      const p = document.createElement("p");
      p.textContent = t;
      box.append(p);
    });
    if (quote) {
      const q = document.createElement("div"), p = document.createElement("p"), from = document.createElement("a");
      q.className = "ask-q";
      p.textContent = quote.text;
      from.href = quote.url;
      from.target = "_blank";
      from.textContent = "——共生之道《" + quote.title + "》";
      q.append(p, from);
      box.append(q);
    }
    (articles || []).filter((a) => !quote || a.url !== quote.url).forEach((a) => {
      const link = document.createElement("a");
      link.className = "ask-a";
      link.href = a.url;
      link.target = "_blank";
      link.textContent = "可以读：《" + a.title + "》";
      box.append(link);
    });
    log.append(box);
    if (role !== "user" && window.gdConvert && localStorage.getItem("gd-script") === "t") window.gdConvert(box);
    return box;
  }

  // 边写边找相近的“常见困惑”：只在这个网页里比对，文字不发出去
  const near = $("ask-near"), QS = JSON.parse($("ask-qs").textContent);
  function suggest() {
    const t = form.elements.q.value;
    const hit = QS.map((x) => [x.k.filter((k) => t.includes(k)).join("").length, x]).filter(([n]) => n).sort((a, b) => b[0] - a[0]).slice(0, 3);
    near.querySelector("ul").replaceChildren(...hit.map(([, x]) => {
      const li = document.createElement("li"), a = document.createElement("a");
      a.href = "/zh/dojos/gongsheng/questions/#" + x.id;
      a.target = "_blank";
      a.textContent = x.q;
      li.append(a);
      return li;
    }));
    near.hidden = !hit.length;
  }
  form.elements.q.addEventListener("input", suggest);

  eg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    form.elements.q.value = b.textContent;
    suggest();
    form.elements.q.focus();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("[type=submit]");
    const q = form.elements.q.value.trim();
    if (btn.disabled || q.length < 2) return;
    const mine = ++run;
    btn.disabled = true;
    eg.hidden = true;
    msg.classList.remove("bad");
    msg.textContent = "正在想，大约需要十几秒……";
    const sent = bubble("user", q);
    if (CRISIS_RE.test(q)) { help.hidden = false; help.scrollIntoView({ block: "nearest" }); }
    form.elements.q.value = "";
    near.hidden = true;
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [...messages.map(({ role, content }) => ({ role, content })), { role: "user", content: q }].slice(-23), used }),
      });
      const data = await res.json().catch(() => ({}));
      if (mine !== run) return;
      if (!res.ok || !data.text) throw new Error(data.error || "暂时没有回答，请稍后再试");
      messages.push({ role: "user", content: q }, { role: "assistant", content: data.text });
      if (data.quote) {
        used.push(data.quote.id);
        messages.at(-1).quote = data.quote;
      }
      if (data.crisis) help.hidden = false;
      const b = bubble("ai", data.text, data.articles, data.quote);
      msg.textContent = "";
      $("ask-copy").hidden = $("ask-clear").hidden = false;
      b.scrollIntoView({ block: "start", behavior: "smooth" });
    } catch (err) {
      if (mine !== run) return;
      sent.remove();
      if (!form.elements.q.value) form.elements.q.value = q; // 不让读者重写一遍
      msg.textContent = err instanceof TypeError ? "网络不通，请稍后再试" : err.message;
      msg.classList.add("bad");
    } finally {
      if (mine === run) btn.disabled = false;
    }
  });

  $("ask-copy").addEventListener("click", async () => {
    const t = messages.map((m) => (m.role === "user" ? "我：" : "理一理（人工智能）：") + m.content + (m.quote ? "\n\n" + m.quote.text + "\n——共生之道《" + m.quote.title + "》" : "")).join("\n\n");
    try { await navigator.clipboard.writeText(t); msg.textContent = "已复制"; } catch { msg.textContent = "复制失败，请手动选择文字"; }
  });
  $("ask-clear").addEventListener("click", () => {
    if (window.gdSpeak) window.gdSpeak.stop();
    run++;
    messages = [];
    used = [];
    log.textContent = msg.textContent = "";
    help.hidden = true;
    eg.hidden = false;
    form.querySelector("[type=submit]").disabled = false;
    $("ask-copy").hidden = $("ask-clear").hidden = true;
  });
})();
