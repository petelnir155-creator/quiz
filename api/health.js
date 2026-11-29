// Quick check of what the server is connected to. Open /api/health in the browser.
import { pg, supabase, redis, store, sbKeyRole } from "../lib/store.js";
import { send } from "../lib/http.js";

const HELP = {
  db_missing: "המשחק לא מחובר למסד נתונים. ב-Vercel: Storage > Create Database > Supabase > Connect, ואז Redeploy.",
  tables_missing: "Supabase מחובר, אבל לא הצלחתי ליצור את הטבלאות לבד (חסר POSTGRES_URL). כדאי לחבר את Supabase דרך Vercel > Storage.",
  tables_not_ready: "הטבלאות נוצרו אבל Supabase עוד לא מזהה אותן. מרעננים את הדף בעוד דקה.",
};

export default async function handler(req, res) {
  const out = { db: null, db_ok: false, postgres_url: !!pg, supabase_key: sbKeyRole, judge_key: !!process.env.ANTHROPIC_API_KEY, redis_still_connected: !!((pg || supabase) && redis && redis.name === "redis") };
  try {
    const s = store(); out.db = s.name;
    await s.getState("2000-01-01");
    // a real write too, so a read-only connection doesn't look healthy
    await s.lock("health-check", 5); await s.unlock("health-check");
    out.db_ok = true;
  } catch (e) { out.error = e.message; if (e.code) out.code = e.code; }
  const notes = [];
  if (out.db_ok) notes.push(`✅ מסד הנתונים (${out.db}) מחובר ועובד.`);
  else if (!pg && (out.code === "42501" || sbKeyRole === "public")) notes.push("❌ המפתח של Supabase שהוזן ב-Vercel הוא המפתח הציבורי (" + sbKeyRole + "), והוא לא מורשה לשמור. צריך להחליף אותו במפתח הסודי (service_role).");
  else notes.push("❌ " + (HELP[out.error] || "יש בעיה בחיבור למסד הנתונים: " + out.error));
  notes.push(out.judge_key ? "✅ יש מפתח לשופט ה-AI." : "❌ חסר מפתח לשופט ה-AI (ANTHROPIC_API_KEY). בינתיים כל תשובה לא ריקה נחשבת נכונה.");
  out.מצב = notes;
  send(res, 200, out);
}
