// Shared storage for the game. Upstash Redis on Vercel, in-memory for local dev.
import { Redis } from "@upstash/redis";

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

export const PLAYER_IDS = ["adi", "dana", "malka", "yaara", "nir"];
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Same normalisation as the browser, so verdict keys match.
export function norm(s) {
  return String(s || "")
    .replace(/[֑-ׇ]/g, "")
    .replace(/["'`״׳.,!?\-–_()]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

class MemoryRedis {
  constructor() { this.h = new Map(); this.s = new Map(); }
  hash(k) { if (!this.h.has(k)) this.h.set(k, new Map()); return this.h.get(k); }
  async hgetall(k) { const m = this.h.get(k); return m && m.size ? Object.fromEntries(m) : null; }
  async hset(k, obj) { const m = this.hash(k); for (const f in obj) m.set(f, obj[f]); return 1; }
  async hsetnx(k, f, v) { const m = this.hash(k); if (m.has(f)) return 0; m.set(f, v); return 1; }
  async get(k) { const e = this.s.get(k); if (!e || (e.exp && e.exp < Date.now())) return null; return e.v; }
  async set(k, v, opts = {}) {
    if (opts.nx && (await this.get(k)) != null) return null;
    this.s.set(k, { v, exp: opts.ex ? Date.now() + opts.ex * 1000 : 0 }); return "OK";
  }
  async del(k) { this.s.delete(k); return 1; }
}

let redis = null;
if (url && token) redis = new Redis({ url, token, automaticDeserialization: false });
else if (!process.env.VERCEL) redis = globalThis.__quizMem || (globalThis.__quizMem = new MemoryRedis());

export function db() {
  if (!redis) { const e = new Error("db_missing"); e.status = 503; throw e; }
  return redis;
}

const K = {
  plays: (d) => `quiz:plays:${d}`,
  ratings: (d) => `quiz:ratings:${d}`,
  appeals: (d) => `quiz:appeals:${d}`,
  judge: (d) => `quiz:judge:${d}`,
  lock: (d) => `quiz:judgelock:${d}`,
  scores: "quiz:scores",
};
export { K };

const parse = (v) => { if (v == null) return null; if (typeof v !== "string") return v; try { return JSON.parse(v); } catch { return null; } };
const parseAll = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, parse(v)]));

export async function getJudge(date) { return parse(await db().get(K.judge(date))); }
export async function setJudge(date, doc) { await db().set(K.judge(date), JSON.stringify(doc)); }

export async function getState(date) {
  const r = db();
  const [plays, ratings, appealsRaw, judge, scores] = await Promise.all([
    r.hgetall(K.plays(date)), r.hgetall(K.ratings(date)), r.hgetall(K.appeals(date)),
    r.get(K.judge(date)), r.hgetall(K.scores),
  ]);
  const appeals = {};
  for (const f of Object.keys(appealsRaw || {})) {
    const i = f.indexOf("|"); const cid = f.slice(0, i), t = f.slice(i + 1);
    (appeals[cid] = appeals[cid] || {})[t] = true;
  }
  return {
    plays: Object.values(parseAll(plays)).filter(Boolean),
    ratings: parseAll(ratings),
    appeals,
    judge: parse(judge),
    scores: parseAll(scores),
  };
}
