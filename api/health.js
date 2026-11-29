// Quick check of what the server is connected to. Open /api/health in the browser.
import { supabase, redis, store } from "../lib/store.js";
import { send } from "../lib/http.js";

export default async function handler(req, res) {
  const out = { db: null, db_ok: false, judge_key: !!process.env.ANTHROPIC_API_KEY, redis_still_connected: !!(supabase && redis && redis.name === "redis") };
  try {
    const s = store(); out.db = s.name;
    await s.getState("2000-01-01"); out.db_ok = true;
  } catch (e) { out.error = e.message; }
  send(res, 200, out);
}
