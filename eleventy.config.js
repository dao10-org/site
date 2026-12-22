// 共道文明平台 — Eleventy 配置
// 内容全部是 src/ 下的 Markdown 文件；构建结果输出到 _site/（纯静态 HTML，可放到任何主机或镜像）。
import { createHash } from "node:crypto";
import { readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import markdownIt from "markdown-it";

export default function (eleventyConfig) {
  // 每次构建一个新版本号，加在脚本和样式的网址后面（?v=…），网站更新后浏览器马上用新文件，不会用缓存里的旧文件
  eleventyConfig.addGlobalData("v", Date.now().toString(36));
  // ---- 静态资源 ----
  eleventyConfig.addPassthroughCopy({ "src/assets": "assets" });
  eleventyConfig.addPassthroughCopy({ "src/_redirects": "_redirects" }); // 短网址

  // 中文加粗：**……。**后面紧跟文字时，Markdown 规则（左右“侧翼”判断）认不出结束的 **，读者会看到原样的星号。
  // 只处理这种情况：加粗内容以中文标点开头或结尾，直接换成 <strong>；代码块里的不动。
  const CJK_PUNCT = "。，、；：！？…—）」』”’《》〈〉（「『“‘【】";
  const boldRe = new RegExp(String.raw`\*\*([^*\n]*?[${CJK_PUNCT}]|[${CJK_PUNCT}][^*\n]*?)\*\*`, "g");
  eleventyConfig.addPreprocessor("cjk-bold", "md", (data, content) => {
    let fence = false;
    return content
      .split("\n")
      .map((line) => {
        if (/^\s*```/.test(line)) fence = !fence;
        return fence ? line : line.replace(boldRe, "<strong>$1</strong>");
      })
      .join("\n");
  });
  // 简繁转换库（本地托管，不依赖任何第三方 CDN，大陆和海外都能加载）
  eleventyConfig.addPassthroughCopy({
    "node_modules/opencc-js/dist/umd/cn2t.js": "assets/vendor/opencc-cn2t.js",
  });

  // ---- 内容集合 ----
  const byDateDesc = (a, b) => b.date - a.date;
  eleventyConfig.addCollection("posts_zh", (api) =>
    api.getFilteredByGlob("src/zh/posts/*.md").sort(byDateDesc)
  );
  eleventyConfig.addCollection("posts_en", (api) =>
    api.getFilteredByGlob("src/en/posts/*.md").sort(byDateDesc)
  );
  eleventyConfig.addCollection("dojos_zh", (api) =>
    api
      .getFilteredByGlob("src/zh/dojos/*.md")
      .filter((d) => !d.data.draft) // draft: true 的道场（尚未获本人同意）不出现
      .sort((a, b) => a.data.joined.localeCompare(b.data.joined))
  );
  // 道场“二级网站”的分页：src/zh/dojos/<代号>/*.md，按 order 排序
  eleventyConfig.addCollection("dojopages_zh", (api) =>
    api
      .getFilteredByGlob("src/zh/dojos/*/*.{md,njk}")
      .sort((a, b) => (a.data.order ?? 99) - (b.data.order ?? 99))
  );

  // ---- 过滤器 ----
  eleventyConfig.addFilter("ymd", (d) => {
    const dt = d instanceof Date ? d : new Date(d);
    return dt.toISOString().slice(0, 10);
  });

  // 根据道场代号找到道场页面
  eleventyConfig.addFilter("dojo", (slug, dojos) =>
    (dojos || []).find((d) => d.fileSlug === slug)
  );

  // 道星参考的道场：代号列表 → 道场页面（不存在或草稿的跳过）
  eleventyConfig.addFilter("dojoList", (slugs, dojos) =>
    (slugs || []).map((s) => dojos.find((d) => d.fileSlug === s)).filter(Boolean)
  );
  // 道星的形式
  eleventyConfig.addFilter("starForm", (f) => ({ online: "线上", offline: "线下", both: "线上兼线下" })[f] || "");
  // 某个道星所在的星座
  eleventyConfig.addFilter("czOf", (czs, code) => (czs || []).filter((c) => c.members.some((m) => m.star === code)));
  // 星座的星图（SVG）：道星均匀排成一圈，没有哪一颗在中心；双方确认的连线画成直线
  eleventyConfig.addFilter("starMap", (cz, stars) => {
    const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    // 排列顺序：沿着连线走一遍（深度优先），相连的道星挨在一起，交叉少一些；没有连线的排在后面
    const adj = {};
    cz.links.forEach(([a, b]) => ((adj[a] ||= []).push(b), (adj[b] ||= []).push(a)));
    const order = [], seen = new Set();
    const walk = (c) => { if (seen.has(c)) return; seen.add(c); order.push(c); (adj[c] || []).forEach(walk); };
    cz.members.forEach((m) => adj[m.star] && walk(m.star));
    cz.members.forEach((m) => walk(m.star));
    const ordered = order.map((c) => cz.members.find((m) => m.star === c)).filter(Boolean);
    const n = ordered.length;
    const W = 720, H = n <= 2 ? 300 : 520, R = n <= 2 ? 170 : Math.min(200, 60 + n * 14);
    const pos = {};
    ordered.forEach((m, i) => {
      const t = n === 1 ? 0 : (-Math.PI / 2) + (2 * Math.PI * i) / n;
      pos[m.star] = n === 1 ? [W / 2, H / 2] : n === 2 ? [W / 2 + (i ? R : -R), H / 2] : [W / 2 + R * Math.cos(t), H / 2 + R * Math.sin(t)];
    });
    const name = (code) => (stars || []).find((s) => s.code === code)?.name || "";
    const lines = cz.links
      .filter(([a, b]) => pos[a] && pos[b])
      .map(([a, b]) => `<line x1="${pos[a][0].toFixed(1)}" y1="${pos[a][1].toFixed(1)}" x2="${pos[b][0].toFixed(1)}" y2="${pos[b][1].toFixed(1)}"/>`)
      .join("");
    const dots = cz.members
      .map((m) => {
        const [x, y] = pos[m.star];
        const below = y >= H / 2 - 1;
        const ty = below ? y + 30 : y - 44;
        return `<a href="/zh/daoxing/#${m.star}"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="11"/><text x="${x.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle"><tspan class="sm-code">${m.star}</tspan><tspan x="${x.toFixed(1)}" dy="17">${esc(name(m.star))}</tspan></text></a>`;
      })
      .join("");
    const alt = `星座 ${cz.code} ${cz.name} 的星图：${n} 个道星，${cz.links.length} 条连线`;
    return `<svg class="star-map" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(alt)}"><g class="sm-lines">${lines}</g><g class="sm-dots">${dots}</g></svg>`;
  });
  // 参考某个道场道义的道星
  // 道星都是共生之道的道星（其他道场用不用道星这种形式，由它们自己决定）
  eleventyConfig.addFilter("starsOf", (stars, slug) => (slug === "gongsheng" ? stars || [] : []));
  // 某道场的一级分页（菜单第一层）。front matter 写 parent: <上级页面文件名> 的是下级页面，不在这里
  eleventyConfig.addFilter("pagesOf", (pages, slug) =>
    (pages || []).filter((p) => p.data.dojoSlug === slug && p.data.inNav !== false && !p.data.parent)
  );
  // 某一级分页的下级页面（菜单里点开后看到的那一层）
  eleventyConfig.addFilter("childrenOf", (pages, slug, parent) =>
    (pages || []).filter((p) => p.data.dojoSlug === slug && p.data.parent === parent && p.data.inNav !== false)
  );

  // 某道场名下的文章
  eleventyConfig.addFilter("postsOf", (posts, slug) =>
    (posts || []).filter((p) => p.data.dojo === slug)
  );

  // 有效推荐：只算“其他道场”的推荐，自荐不计
  const validRecs = (p) =>
    [...new Set(p.data.recommendedBy || [])].filter((r) => r !== p.data.dojo);
  eleventyConfig.addFilter("validRecs", validRecs);
  eleventyConfig.addFilter("others", (recs, self) => [...new Set(recs || [])].filter((r) => r !== self));
  eleventyConfig.addFilter("recommended", (posts, n = 6) =>
    (posts || [])
      .filter((p) => validRecs(p).length > 0)
      .sort((a, b) => validRecs(b).length - validRecs(a).length || b.date - a.date)
      .slice(0, n)
  );

  // 图片的实际像素尺寸（"宽x高"），用于“添加到桌面”的图标说明；只认 PNG 和 JPEG，读不出时返回 ""
  eleventyConfig.addFilter("imgSize", (src) => {
    try {
      const b = readFileSync(path.join("src", String(src || "").split("?")[0]));
      if (b.readUInt32BE(0) === 0x89504e47) return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
      if (b[0] === 0xff && b[1] === 0xd8) {
        for (let i = 2; i + 9 < b.length; ) {
          if (b[i] !== 0xff) { i++; continue; }
          const m = b[i + 1];
          if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
            return `${b.readUInt16BE(i + 7)}x${b.readUInt16BE(i + 5)}`;
          i += 2 + b.readUInt16BE(i + 2);
        }
      }
    } catch {}
    return "";
  });
  eleventyConfig.addFilter("json", (v) => JSON.stringify(v));

  eleventyConfig.addFilter("head", (arr, n) => (arr || []).slice(0, n));
  // 反向链接：哪些文章提到了某篇文章（扫描正文里的 /zh/library/<slug>/ 链接）
  let citeCache = null, citeKey = null;
  const citeMap = (posts) => {
    if (citeKey === posts && citeCache) return citeCache;
    const m = new Map();
    for (const p of posts || []) {
      let raw = "";
      try { raw = readFileSync(p.inputPath, "utf8"); } catch {}
      const seen = new Set();
      for (const x of raw.matchAll(/\/zh\/library\/([A-Za-z0-9._~-]+)\//g)) {
        const u = `/zh/library/${x[1]}/`;
        if (u === p.url || seen.has(u)) continue;
        seen.add(u);
        if (!m.has(u)) m.set(u, []);
        m.get(u).push({ t: p.data.title + (p.data.origin ? `（${p.data.origin}）` : ""), u: p.url });
      }
    }
    citeKey = posts; citeCache = m;
    return m;
  };
  eleventyConfig.addFilter("citedBy", (posts, url) => citeMap(posts).get(url) || []);

  // 标签：统计所有文章用到的标签和篇数，多的在前
  eleventyConfig.addFilter("topicCounts", (posts) => {
    const m = new Map();
    for (const p of posts || []) for (const t of p.data.topics || []) m.set(t, (m.get(t) || 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh")).map(([name, n]) => ({ name, n }));
  });
  // 取出某个字段的所有不同取值（保持先后顺序），例如共道推荐里出现过的平台
  eleventyConfig.addFilter("uniqBy", (arr, key) => [...new Set((arr || []).map((x) => x[key]).filter(Boolean))]);
  eleventyConfig.addFilter("findBy", (arr, key, value) => (arr || []).find((x) => x[key] === value));

  // 纯文本摘要（用于列表、搜索索引）
  const plain = (html) =>
    String(html || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  eleventyConfig.addFilter("plain", plain);
  eleventyConfig.addFilter("excerpt", (html, n = 90) => {
    const t = plain(html);
    return t.length > n ? t.slice(0, n) + "……" : t;
  });

  // Markdown 原文 → 纯文本摘要（用于分享卡片的描述）
  eleventyConfig.addFilter("mdExcerpt", (md, n = 110) => {
    const t = String(md || "")
      .replace(/^---[\s\S]*?---/, "")          // 去掉 front matter
      .replace(/<[^>]+>/g, " ")                   // HTML 标签
      .replace(/\{[%{][\s\S]*?[%}]\}/g, " ")   // 模板语句
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // 链接只留文字
      .replace(/[#>*_`|~-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return t.length > n ? t.slice(0, n) + "……" : t;
  });

  // 长文目录：给每个 h2 加锚点（如 #第一章、#引言），可以直接分享到某一章
  // 返回 { html, toc }
  eleventyConfig.addFilter("chapters", (html) => {
    const toc = [];
    const used = new Set();
    const out = String(html || "").replace(/<h2>([\s\S]*?)<\/h2>/g, (all, inner) => {
      const text = inner.replace(/<[^>]+>/g, "").trim();
      let id = text.split(/[：:]/)[0].replace(/[\s"'<>#?&]+/g, "") || "ch";
      while (used.has(id)) id += "-";
      used.add(id);
      toc.push({ id, text });
      return `<h2 id="${id}">${inner}</h2>`;
    });
    return { html: out, toc };
  });

  // 外部链接条目：识别平台和类型（文章 / 视频 / 音频）
  // front matter 写 link: 网址；可选 linkKind: 视频 | 文章 | 音频 覆盖自动判断
  const PLATFORMS = [
    [/(^|\.)mp\.weixin\.qq\.com$/, "微信公众号", "文章"],
    [/(^|\.)channels\.weixin\.qq\.com$/, "微信视频号", "视频"],
    [/(^|\.)(youtube\.com|youtu\.be)$/, "YouTube", "视频"],
    [/(^|\.)(x\.com|twitter\.com)$/, "X（Twitter）", "帖子"],
    [/(^|\.)bilibili\.com$|(^|\.)b23\.tv$/, "哔哩哔哩", "视频"],
    [/(^|\.)(douyin\.com|iesdouyin\.com)$/, "抖音", "视频"],
    [/(^|\.)tiktok\.com$/, "TikTok", "视频"],
    [/(^|\.)(facebook\.com|fb\.watch)$/, "Facebook", "帖子"],
    [/(^|\.)instagram\.com$/, "Instagram", "帖子"],
    [/(^|\.)t\.me$/, "Telegram", "帖子"],
    [/(^|\.)vimeo\.com$/, "Vimeo", "视频"],
    [/(^|\.)rumble\.com$/, "Rumble", "视频"],
    [/(^|\.)zhihu\.com$/, "知乎", "文章"],
    [/(^|\.)weibo\.(com|cn)$/, "微博", "帖子"],
    [/(^|\.)xiaohongshu\.com$/, "小红书", "帖子"],
    [/(^|\.)(podcasts\.apple\.com|xiaoyuzhoufm\.com|ximalaya\.com)$/, "播客", "音频"],
    [/(^|\.)substack\.com$/, "Substack", "文章"],
    [/(^|\.)medium\.com$/, "Medium", "文章"],
  ];
  eleventyConfig.addFilter("ext", (url, kind) => {
    let host = "";
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return null; }
    const hit = PLATFORMS.find(([re]) => re.test(host));
    return { url, host, platform: hit ? hit[1] : host, kind: kind || (hit ? hit[2] : "网页") };
  });

  // 道场在网页上自己编辑的介绍（Markdown）：不允许 HTML（自动转义），不允许外链图片（保护读者隐私），
  // 图片只能通过“道场图片”上传到本站。
  const userMd = markdownIt({ html: false, linkify: true, breaks: true }).disable("image");
  const defaultLink = userMd.renderer.rules.link_open || ((t, i, o, e, s) => s.renderToken(t, i, o));
  userMd.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
    tokens[idx].attrSet("rel", "noopener nofollow");
    return defaultLink(tokens, idx, opts, env, self);
  };
  eleventyConfig.addFilter("mdUser", (s) => userMd.render(String(s || "")));

  // 联系方式：网址、邮箱变成链接，其他（微信号、视频号名称等）只显示文字
  eleventyConfig.addFilter("contactHref", (v) => {
    const s = String(v || "").trim();
    if (/^https?:\/\/\S+$/i.test(s)) return s;
    if (/^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i.test(s)) return "mailto:" + s;
    return null;
  });

  // URL 编码（分享链接用）
  eleventyConfig.addFilter("enc", (s) => encodeURIComponent(String(s ?? "")));

  // ---- 构建完成后：为离线合集生成 SHA-256 校验文件和清单 ----
  eleventyConfig.on("eleventy.after", async ({ dir }) => {
    const dl = path.join(dir.output, "downloads");
    await mkdir(dl, { recursive: true });
    const files = (await readdir(dl)).filter(
      (f) => !f.endsWith(".sha256") && f !== "manifest.json"
    );
    const manifest = [];
    for (const f of files) {
      const buf = await readFile(path.join(dl, f));
      const sha256 = createHash("sha256").update(buf).digest("hex");
      await writeFile(path.join(dl, f + ".sha256"), `${sha256}  ${f}\n`);
      manifest.push({ file: f, bytes: buf.length, sha256 });
    }
    await writeFile(
      path.join(dl, "manifest.json"),
      JSON.stringify({ generated: new Date().toISOString(), files: manifest }, null, 2)
    );
  });

  return {
    dir: { input: "src", includes: "_includes", data: "_data", output: "_site" },
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
  };
}
