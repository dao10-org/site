// 常见困惑：从别处点进来时，自动打开那一个问题；每个回答加“听”按钮
(() => {
  const open = () => {
    const d = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (d && d.matches("details.qa")) { d.open = true; d.scrollIntoView({ block: "start" }); }
  };
  // 朗读脚本在本脚本之后加载，等页面全部就绪再加按钮
  addEventListener("DOMContentLoaded", () => window.gdSpeak && document.querySelectorAll("details.qa").forEach((d) => {
    const ps = [...d.querySelectorAll(".qa-a > p")].filter((p) => !p.querySelector("a"));
    d.querySelector(".qa-a").prepend(window.gdSpeak.button(() => [d.querySelector("summary").textContent + "。", ...ps.map((p) => p.textContent)]));
  }));
  addEventListener("hashchange", open);
  open();
})();
