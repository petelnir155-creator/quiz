// One-time copy of results from Upstash Redis into Supabase.
// Safe to run more than once: it never overwrites a row that is already in Supabase, and never deletes from Redis.
import { pg, supabase, redis } from "../lib/store.js";
import { send, fail } from "../lib/http.js";

export default async function handler(req, res) {
  try {
    const target = pg || supabase;
    if (!target) return send(res, 400, { error: "supabase_not_connected" });
    if (!redis || redis.name !== "redis") return send(res, 400, { error: "redis_not_connected" });
    const copied = await target.load(await redis.dump());
    send(res, 200, { ok: true, copied });
  } catch (e) { fail(res, e); }
}
