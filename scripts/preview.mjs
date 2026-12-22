// 本机完整预览：网页（_site）+ 账号后台（wrangler dev，端口 8787）合在 http://localhost:8080
// 用法见 README“本机预览（含后台）”
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
const root = path.resolve("_site");
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".xml": "application/xml", ".webmanifest": "application/manifest+json" };
createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (url.pathname.startsWith("/api/")) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = {};
      for (const k of ["content-type", "cookie", "origin"]) if (req.headers[k]) headers[k] = req.headers[k];
      const r = await fetch("http://127.0.0.1:8787" + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual" });
      const out = { "Content-Type": r.headers.get("content-type") || "application/json" };
      if (r.headers.getSetCookie().length) out["Set-Cookie"] = r.headers.getSetCookie();
      if (r.headers.get("location")) out.Location = r.headers.get("location");
      res.writeHead(r.status, out);
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    let file = path.join(root, decodeURIComponent(url.pathname));
    if (!file.startsWith(root)) throw 0;
    if (url.pathname.endsWith("/")) file = path.join(file, "index.html");
    const buf = await readFile(file);
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(buf);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("没有这个页面，或后台没有启动");
  }
}).listen(8080, "127.0.0.1", () => console.log("http://localhost:8080/zh/"));
