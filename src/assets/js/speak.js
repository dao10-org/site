// 朗读：用读者设备自带的语音，声音在本机生成，文字不发给任何人
// 只选本机语音（localService）；浏览器的“在线语音”会把文字传给浏览器厂商，不用
(() => {
  const synth = window.speechSynthesis;
  if (!synth || !window.SpeechSynthesisUtterance) return;
  const lang = document.documentElement.lang.startsWith("en") ? "en" : "zh";
  let voice = null, current = null, run = 0;
  const pick = () => {
    const list = synth.getVoices().filter((v) => v.localService && v.lang.toLowerCase().replace("_", "-").startsWith(lang));
    voice = list.find((v) => /^(zh-(cn|hans)|cmn|en-us)/i.test(v.lang.replace("_", "-"))) || list[0] || null;
  };
  pick();
  synth.addEventListener?.("voiceschanged", pick);

  const T = lang === "en"
    ? { play: "🔊 Listen", stop: "■ Stop", none: "No local voice on this device" }
    : { play: "🔊 听", stop: "■ 停", none: "这台设备没有自带的中文语音" };

  function stop() {
    run++;
    synth.cancel();
    if (current) current.textContent = current.dataset.play;
    current = null;
  }
  // 切成短句再读：有的浏览器读长段会中途停掉
  function cut(parts) {
    return parts.flatMap((p) => p.match(/[^。！？；!?;]+[。！？；!?;”」』）]*/g) || []).map((x) => x.trim()).filter((x) => /[\p{L}\p{N}]/u.test(x));
  }
  function play(btn, parts) {
    stop();
    if (!voice) pick();
    if (!voice) { btn.textContent = T.none; return; }
    const mine = run, list = cut(parts);
    let i = 0;
    current = btn;
    btn.textContent = T.stop;
    const next = () => {
      if (mine !== run) return;
      if (i >= list.length) return stop();
      const u = new SpeechSynthesisUtterance(list[i++]);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = 0.95;
      u.onend = next;
      u.onerror = () => { if (mine === run) stop(); };
      synth.speak(u);
    };
    next();
  }
  function button(getParts, label = T.play) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tool-btn speak-btn";
    b.textContent = b.dataset.play = label;
    b.addEventListener("click", () => (current === b ? stop() : play(b, getParts())));
    return b;
  }
  window.gdSpeak = { button, stop };
  addEventListener("pagehide", stop);

  // 文章页：标题下面加“听”按钮，只读正文，不读目录、表格、脚注
  const post = document.querySelector("article.post");
  const h1 = post && post.querySelector("h1");
  if (h1) {
    const brief = post.querySelector(".brief");
    const b = button(() => [h1.textContent, ...[...post.querySelectorAll(":scope > p, :scope > h2, :scope > h3, :scope > blockquote, :scope > ul > li, :scope > ol > li")]
      .filter((e) => !e.matches(".meta, .topics")).map((e) => e.textContent)], brief ? "🔊 听全文" : T.play);
    h1.after(b);
    if (brief) brief.querySelector("h2").after(button(() => [...brief.querySelectorAll("p")].map((e) => e.textContent), "🔊 听一分钟版"));
  }
})();
