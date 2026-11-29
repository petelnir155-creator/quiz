// All writes from the browser go through here.
import { store, PLAYER_IDS, DATE_RE } from "../lib/store.js";
import { send, readJson, fail } from "../lib/http.js";

const bad = (m) => Object.assign(new Error(m), { status: 400 });
const str = (v, max) => String(v ?? "").slice(0, max);
const player = (v) => { if (!PLAYER_IDS.includes(v)) throw bad("bad_player"); return v; };

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "method" });
  try {
    const b = await readJson(req);
    if (!DATE_RE.test(b.date || "")) throw bad("bad_date");
    const db = store(), at = new Date().toISOString();

    switch (b.kind) {
      case "play": {
        // Only the first result of the day counts: HSETNX never overwrites.
        const answers = (Array.isArray(b.answers) ? b.answers : []).slice(0, 10)
          .map((a) => ({ cid: str(a && a.cid, 40), text: str(a && a.text, 80) }));
        const doc = { date: b.date, player: player(b.player), answers, at };
        return send(res, 200, { saved: await db.addPlay(doc) });
      }
      case "rating": {
        const score = Math.max(0, Math.min(100, Math.round(Number(b.score) || 0)));
        // The star of the day rates each teammate's answer about them: one rating per asker.
        const doc = { date: b.date, subject: player(b.subject), asker: player(b.asker), cid: str(b.cid, 40), score, at };
        if (doc.subject === doc.asker) throw bad("self_rating");
        await db.putRating(doc);
        return send(res, 200, { ok: true });
      }
      case "appeal": {
        const cid = str(b.cid, 40), t = str(b.t, 120);
        if (!cid || !t) throw bad("bad_appeal");
        // An appeal waits for ניר to decide. Don't reopen one that was already sent or decided.
        const cur = (await db.getState(b.date)).appeals?.[cid]?.[t];
        if (cur) return send(res, 200, { ok: true, kept: true });
        await db.addAppeal(b.date, cid, t, { by: player(b.by), at, status: "pending" });
        return send(res, 200, { ok: true });
      }
      case "appeal_decide": {
        // Only ניר approves or rejects appeals.
        if (b.by !== "nir") throw Object.assign(new Error("not_allowed"), { status: 403 });
        const cid = str(b.cid, 40), t = str(b.t, 120), status = b.status;
        if (!cid || !t || !["approved", "rejected"].includes(status)) throw bad("bad_decision");
        const cur = (await db.getState(b.date)).appeals?.[cid]?.[t];
        if (!cur) throw bad("no_appeal");
        await db.addAppeal(b.date, cid, t, { ...cur, status, decided_at: at });
        return send(res, 200, { ok: true });
      }
      case "scores": {
        const d = b.doc || {}, totals = {};
        for (const id of PLAYER_IDS) if (d.totals && id in d.totals) totals[id] = Math.round(Number(d.totals[id]) || 0);
        const doc = { date: b.date, totals, final: !!d.final, players: Object.keys(totals).length, star: PLAYER_IDS.includes(d.star) ? d.star : null };
        await db.putScores(doc);
        return send(res, 200, { ok: true });
      }
      case "judge": {
        // Fallback verdicts written by the browser when the AI judge is unavailable.
        // Never overwrite an AI verdict for the same answers.
        const d = b.doc || {};
        const cur = await db.getJudge(b.date);
        if (cur && cur.by === "ai" && cur.sig === d.sig) return send(res, 200, { ok: true, kept: true });
        await db.setJudge(b.date, { sig: str(d.sig, 20000), verdicts: d.verdicts || {}, by: "fallback", at });
        return send(res, 200, { ok: true });
      }
      default: throw bad("bad_kind");
    }
  } catch (e) { fail(res, e); }
}
