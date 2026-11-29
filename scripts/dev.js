// Local preview without Vercel: node scripts/dev.js, then open http://localhost:3000
// Without Redis env vars it keeps data in memory; without ANTHROPIC_API_KEY the judge falls back to exact matching.
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve("public");
const types = { ".html": "text/html; charset=utf-8", ".jpg": "image/jpeg", ".js": "text/javascript", ".css": "text/css" };
const routes = Object.fromEntries(["state", "save", "judge", "health", "migrate"].map((n) => ["/api/" + n, `../api/${n}.js`]));

http.createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  if (routes[p]) return (await import(routes[p])).default(req, res);
  const file = path.join(root, p === "/" ? "index.html" : p);
  if (!file.startsWith(root)) { res.statusCode = 403; return res.end(); }
  try { const body = await readFile(file); res.setHeader("content-type", types[path.extname(file)] || "application/octet-stream"); res.end(body); }
  catch { res.statusCode = 404; res.end("not found"); }
}).listen(process.env.PORT || 3000, () => console.log("http://localhost:" + (process.env.PORT || 3000)));
