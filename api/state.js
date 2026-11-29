import { store, DATE_RE } from "../lib/store.js";
import { send, fail } from "../lib/http.js";

export default async function handler(req, res) {
  try {
    const date = new URL(req.url, "http://x").searchParams.get("date") || "";
    if (!DATE_RE.test(date)) return send(res, 400, { error: "bad_date" });
    send(res, 200, await store().getState(date));
  } catch (e) { fail(res, e); }
}
