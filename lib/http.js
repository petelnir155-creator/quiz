export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

export async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 100_000) throw Object.assign(new Error("too_large"), { status: 413 }); }
  return JSON.parse(raw || "{}");
}

export function fail(res, e) {
  const status = e.status || 500;
  if (status >= 500 && e.message !== "db_missing") console.error(e);
  // Pass a short database error code along (e.g. 42501), so problems can be diagnosed from the browser.
  const detail = status >= 500 && e.code ? String(e.code).slice(0, 20) : undefined;
  // ...and the start of the message, so a player can paste it to us.
  const msg = status >= 500 && e.message ? String(e.message).slice(0, 160) : undefined;
  send(res, status, { error: status >= 500 && e.message !== "db_missing" ? "server_error" : e.message, detail, msg });
}
