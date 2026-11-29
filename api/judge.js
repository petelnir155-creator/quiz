// AI judge: decides which answers fit the category and groups answers that mean the same thing.
// Runs on the server so the Anthropic API key never reaches the browser.
import Anthropic from "@anthropic-ai/sdk";
import { db, K, DATE_RE, norm, getJudge, setJudge } from "../lib/store.js";
import { send, readJson, fail } from "../lib/http.js";

const MODEL = process.env.ANTHROPIC_MODEL || "claude-opus-5-5";
const client = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["rounds"],
  properties: {
    rounds: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["cid", "answers"],
        properties: {
          cid: { type: "string" },
          answers: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["a", "ok", "g", "r"],
              properties: { a: { type: "string" }, ok: { type: "boolean" }, g: { type: "string" }, r: { type: "string" } },
            },
          },
        },
      },
    },
  },
};

function buildPrompt(rounds) {
  return `את/ה השופט/ת של משחק נדירות בעברית בסגנון "הבויידעם". לכל סבב יש קטגוריה (ולפעמים תנאי), ושחקנים כתבו תשובות.
לכל תשובה החזר/י:
- ok: האם התשובה מתאימה לקטגוריה ולתנאי. השחקנים כותבים מהר, בלחץ של 30 שניות, אז היה/י מקל/ה מאוד:
  * שגיאות כתיב, אותיות מתחלפות (למשל "בתכונית" במקום "במכונית"), תעתיק, כינויים, שם חלקי, ציטוט לא מדויק או מילים חסרות הם בסדר גמור.
  * אם התשובה סבירה ואת/ה לא בטוח/ה שהיא שגויה, תן/י ok: true. ספק תמיד לטובת השחקן. הידע שלך על תרבות ישראלית חלקי, אז אל תפסול/י רק כי לא שמעת על משהו.
  * false רק כשבטוח שהתשובה לא מתאימה: דבר אחר לגמרי, הפרה ברורה של התנאי, ריקה או ג'יבריש.
- r: רק כש-ok הוא false, סיבה קצרה בעברית למה נפסלה (עד 8 מילים, למשל "זה שיר של משינה, לא של אתניקס"). אחרת מחרוזת ריקה.
- סבבים עם "office": true הם שאלות על המשרד ועל הצוות, שאת/ה לא מכיר/ה. בהם תמיד ok: true (חוץ מתשובה ריקה או ג'יבריש), ולא שופטים אם התשובה נכונה. רק מאחדים תשובות שמתכוונות לאותו אדם או דבר.
- g: שם קנוני קצר בעברית לדבר שהתשובה מתייחסת אליו. תשובות שמתכוונות לאותו דבר חייבות לקבל g זהה לגמרי (למשל "אריק" ו"אריק איינשטיין" כששניהם מתכוונים לאותו אדם).
החזר/י JSON בצורה: {"rounds":[{"cid":"...","answers":[{"a":"<התשובה בדיוק כפי שנכתבה>","ok":true,"g":"...","r":""}]}]}
הנתונים: ${JSON.stringify(rounds)}`;
}

async function askClaude(prompt) {
  const base = {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content: prompt }],
  };
  let msg;
  try {
    // If a safety classifier declines, let the API retry on a fallback model.
    msg = await client.beta.messages.create({ ...base, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
  } catch (e) {
    if (!(e instanceof Anthropic.BadRequestError)) throw e;
    msg = await client.messages.create(base);
  }
  if (msg.stop_reason === "refusal") throw new Error("refusal");
  const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return JSON.parse(text);
}

const bad = (m) => Object.assign(new Error(m), { status: 400 });

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "method" });
  let lockKey = null;
  try {
    const b = await readJson(req);
    if (!DATE_RE.test(b.date || "")) throw bad("bad_date");
    const sig = String(b.sig || "").slice(0, 20000);
    const rounds = (Array.isArray(b.rounds) ? b.rounds : []).slice(0, 8).map((r) => ({
      cid: String(r.cid || "").slice(0, 40),
      category: String(r.category || "").slice(0, 120),
      condition: r.condition ? String(r.condition).slice(0, 120) : null,
      office: !!r.office,
      answers: (Array.isArray(r.answers) ? r.answers : []).slice(0, 6).map((a) => String(a).slice(0, 80)),
    })).filter((r) => r.cid && r.answers.length);
    if (!sig || !rounds.length) throw bad("nothing_to_judge");

    const cur = await getJudge(b.date);
    if (cur && cur.sig === sig && cur.by === "ai") return send(res, 200, { judge: cur });
    if (!client) return send(res, 503, { error: "no_api_key" });

    // One judge at a time per day, so five browsers don't all pay for the same call.
    lockKey = K.lock(b.date);
    const got = await db().set(lockKey, sig.slice(0, 64), { nx: true, ex: 110 });
    if (!got) { lockKey = null; return send(res, 200, { pending: true }); }

    const out = await askClaude(buildPrompt(rounds));
    const v = {};
    const officeCids = new Set(rounds.filter((r) => r.office).map((r) => r.cid));
    for (const r of (out && out.rounds) || []) {
      v[r.cid] = v[r.cid] || {};
      for (const a of r.answers || []) {
        const t = norm(a.a);
        // Office questions are never rejected: the judge doesn't know the people in the office.
        if (t) v[r.cid][t] = { ok: officeCids.has(r.cid) || !!a.ok, g: String(a.g || a.a).slice(0, 80), r: String(a.r || "").slice(0, 120) };
      }
    }
    // Anything the judge skipped falls back to exact matching.
    for (const r of rounds) for (const a of r.answers) {
      const t = norm(a); if (!t) continue;
      v[r.cid] = v[r.cid] || {};
      if (!v[r.cid][t]) v[r.cid][t] = { ok: true, g: t };
    }
    const doc = { sig, verdicts: v, by: "ai", at: new Date().toISOString() };
    await setJudge(b.date, doc);
    send(res, 200, { judge: doc });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return send(res, 429, { error: "rate_limited" });
    if (e instanceof Anthropic.APIError) { console.error(e); return send(res, 502, { error: "judge_failed" }); }
    if (e instanceof SyntaxError) { console.error(e); return send(res, 502, { error: "judge_failed" }); }
    fail(res, e);
  } finally {
    if (lockKey) { try { await db().del(lockKey); } catch {} }
  }
}
