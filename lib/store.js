// Shared storage for the game.
// Supabase when SUPABASE_URL + a service key are set, otherwise Upstash Redis, otherwise (local dev only) memory.
import { Redis } from "@upstash/redis";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { SCHEMA } from "./schema.js";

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

const missing = () => Object.assign(new Error("db_missing"), { status: 503 });

// ---------- Redis (Upstash) / memory ----------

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
  async keys(pattern) {
    const re = new RegExp("^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
    return [...this.h.keys(), ...this.s.keys()].filter((k) => re.test(k));
  }
}

const K = {
  plays: (d) => `quiz:plays:${d}`,
  ratings: (d) => `quiz:ratings:${d}`,
  appeals: (d) => `quiz:appeals:${d}`,
  judge: (d) => `quiz:judge:${d}`,
  lock: (d) => `quiz:judgelock:${d}`,
  scores: "quiz:scores",
};
const parse = (v) => { if (v == null) return null; if (typeof v !== "string") return v; try { return JSON.parse(v); } catch { return null; } };
const parseAll = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, parse(v)]));

function redisStore(r) {
  return {
    name: r instanceof MemoryRedis ? "memory" : "redis",
    raw: r,
    async getState(date) {
      const [plays, ratings, appealsRaw, judge, scores] = await Promise.all([
        r.hgetall(K.plays(date)), r.hgetall(K.ratings(date)), r.hgetall(K.appeals(date)),
        r.get(K.judge(date)), r.hgetall(K.scores),
      ]);
      const appeals = {};
      for (const [f, v] of Object.entries(appealsRaw || {})) {
        const i = f.indexOf("|"); const cid = f.slice(0, i), t = f.slice(i + 1);
        (appeals[cid] = appeals[cid] || {})[t] = parse(v) || {};
      }
      return {
        plays: Object.values(parseAll(plays)).filter(Boolean),
        ratings: parseAll(ratings), appeals, judge: parse(judge), scores: parseAll(scores),
      };
    },
    async addPlay(doc) { return (await r.hsetnx(K.plays(doc.date), doc.player, JSON.stringify(doc))) === 1; },
    async putRating(doc) { await r.hset(K.ratings(doc.date), { [doc.asker]: JSON.stringify(doc) }); },
    async addAppeal(date, cid, t, meta) { await r.hset(K.appeals(date), { [`${cid}|${t}`]: JSON.stringify(meta) }); },
    async putScores(doc) { await r.hset(K.scores, { [doc.date]: JSON.stringify(doc) }); },
    async getJudge(date) { return parse(await r.get(K.judge(date))); },
    async setJudge(date, doc) { await r.set(K.judge(date), JSON.stringify(doc)); },
    async lock(date, secs) { return !!(await r.set(K.lock(date), "1", { nx: true, ex: secs })); },
    async unlock(date) { await r.del(K.lock(date)); },
    // Everything stored, for copying into Supabase.
    async dump() {
      const out = { plays: [], ratings: [], appeals: [], judge: [], scores: [] };
      for (const key of await r.keys("quiz:*")) {
        const [, kind, date] = key.split(":");
        if (kind === "plays") out.plays.push(...Object.values(parseAll(await r.hgetall(key))).filter(Boolean));
        else if (kind === "ratings") out.ratings.push(...Object.values(parseAll(await r.hgetall(key))).filter(Boolean));
        else if (kind === "appeals") for (const [f, v] of Object.entries(parseAll(await r.hgetall(key)))) {
          const i = f.indexOf("|"); out.appeals.push({ date, cid: f.slice(0, i), t: f.slice(i + 1), meta: v || {} });
        }
        else if (kind === "judge") { const d = parse(await r.get(key)); if (d) out.judge.push({ date, doc: d }); }
        else if (kind === "scores") out.scores.push(...Object.values(parseAll(await r.hgetall(key))).filter(Boolean));
      }
      return out;
    },
  };
}

// ---------- Supabase ----------
// Tables are created by supabase/schema.sql. Row level security is on with no policies,
// so only the server (service key) can read or write.

function supabaseStore(sb) {
  const ok = ({ data, error }) => { if (error) throw Object.assign(new Error(error.message), { code: error.code }); return data; };
  return {
    name: "supabase",
    async getState(date) {
      const [plays, ratings, appealsRows, judge, scores] = await Promise.all([
        sb.from("quiz_plays").select("doc").eq("date", date).then(ok),
        sb.from("quiz_ratings").select("asker,doc").eq("date", date).then(ok),
        sb.from("quiz_appeals").select("cid,answer,doc").eq("date", date).then(ok),
        sb.from("quiz_judge").select("doc").eq("date", date).maybeSingle().then(ok),
        sb.from("quiz_scores").select("date,doc").then(ok),
      ]);
      const appeals = {};
      for (const a of appealsRows) (appeals[a.cid] = appeals[a.cid] || {})[a.answer] = a.doc || {};
      return {
        plays: plays.map((p) => p.doc),
        ratings: Object.fromEntries(ratings.map((r) => [r.asker, r.doc])),
        appeals,
        judge: judge ? judge.doc : null,
        scores: Object.fromEntries(scores.map((s) => [s.date, s.doc])),
      };
    },
    async addPlay(doc) {
      const { error } = await sb.from("quiz_plays").insert({ date: doc.date, player: doc.player, doc });
      if (!error) return true;
      if (error.code === "23505") return false; // already played today: the first result stays
      throw Object.assign(new Error(error.message), { code: error.code });
    },
    async putRating(doc) { ok(await sb.from("quiz_ratings").upsert({ date: doc.date, asker: doc.asker, doc }, { onConflict: "date,asker" })); },
    async addAppeal(date, cid, t, meta) { ok(await sb.from("quiz_appeals").upsert({ date, cid, answer: t, doc: meta }, { onConflict: "date,cid,answer" })); },
    async putScores(doc) { ok(await sb.from("quiz_scores").upsert({ date: doc.date, doc }, { onConflict: "date" })); },
    async getJudge(date) { const r = ok(await sb.from("quiz_judge").select("doc").eq("date", date).maybeSingle()); return r ? r.doc : null; },
    async setJudge(date, doc) { ok(await sb.from("quiz_judge").upsert({ date, doc }, { onConflict: "date" })); },
    async lock(date, secs) {
      const key = "judge:" + date;
      ok(await sb.from("quiz_locks").delete().eq("key", key).lt("expires_at", new Date().toISOString()));
      const { error } = await sb.from("quiz_locks").insert({ key, expires_at: new Date(Date.now() + secs * 1000).toISOString() });
      if (!error) return true;
      if (error.code === "23505") return false;
      throw Object.assign(new Error(error.message), { code: error.code });
    },
    async unlock(date) { ok(await sb.from("quiz_locks").delete().eq("key", "judge:" + date)); },
    // Copy rows in without overwriting anything already in Supabase.
    async load(d) {
      const ins = async (table, rows, onConflict) => {
        if (!rows.length) return 0;
        ok(await sb.from(table).upsert(rows, { onConflict, ignoreDuplicates: true }));
        return rows.length;
      };
      return {
        plays: await ins("quiz_plays", d.plays.map((p) => ({ date: p.date, player: p.player, doc: p })), "date,player"),
        ratings: await ins("quiz_ratings", d.ratings.map((r) => ({ date: r.date, asker: r.asker, doc: r })), "date,asker"),
        appeals: await ins("quiz_appeals", d.appeals.map((a) => ({ date: a.date, cid: a.cid, answer: a.t, doc: a.meta })), "date,cid,answer"),
        judge: await ins("quiz_judge", d.judge, "date"),
        scores: await ins("quiz_scores", d.scores.map((s) => ({ date: s.date, doc: s })), "date"),
      };
    },
  };
}


// ---------- Postgres (direct) ----------
// Preferred when Vercel's Supabase integration provides POSTGRES_URL: the database role bypasses
// row level security, so it doesn't matter which Supabase API key ended up in the settings.

function pgStore(sql, ddlUrl) {
  let ready = null;
  const ensure = () => (ready ||= (async () => {
    try { await sql`select 1 from quiz_scores limit 1`; return "ok"; }
    catch (e) { if (e.code !== "42P01") throw e; }
    const ddl = ddlUrl ? postgres(ddlUrl, pgOpts(ddlUrl)) : sql;
    try { await ddl.unsafe(SCHEMA); try { await ddl.unsafe("notify pgrst, 'reload schema'"); } catch {} }
    finally { if (ddl !== sql) await ddl.end({ timeout: 5 }); }
    return "created";
  })().catch((e) => { ready = null; throw e; }));
  const s = {
    name: "postgres",
    async getState(date) {
      const [plays, ratings, appealsRows, judge, scores] = await Promise.all([
        sql`select doc from quiz_plays where date = ${date}`,
        sql`select asker, doc from quiz_ratings where date = ${date}`,
        sql`select cid, answer, doc from quiz_appeals where date = ${date}`,
        sql`select doc from quiz_judge where date = ${date}`,
        sql`select date, doc from quiz_scores`,
      ]);
      const appeals = {};
      for (const a of appealsRows) (appeals[a.cid] = appeals[a.cid] || {})[a.answer] = a.doc || {};
      return {
        plays: plays.map((p) => p.doc),
        ratings: Object.fromEntries(ratings.map((r) => [r.asker, r.doc])),
        appeals,
        judge: judge.length ? judge[0].doc : null,
        scores: Object.fromEntries(scores.map((r) => [r.date, r.doc])),
      };
    },
    async addPlay(doc) {
      const r = await sql`insert into quiz_plays (date, player, doc) values (${doc.date}, ${doc.player}, ${sql.json(doc)}) on conflict do nothing returning player`;
      return r.length === 1; // already played today: the first result stays
    },
    async putRating(doc) { await sql`insert into quiz_ratings (date, asker, doc) values (${doc.date}, ${doc.asker}, ${sql.json(doc)}) on conflict (date, asker) do update set doc = excluded.doc`; },
    async addAppeal(date, cid, t, meta) { await sql`insert into quiz_appeals (date, cid, answer, doc) values (${date}, ${cid}, ${t}, ${sql.json(meta)}) on conflict (date, cid, answer) do update set doc = excluded.doc`; },
    async putScores(doc) { await sql`insert into quiz_scores (date, doc) values (${doc.date}, ${sql.json(doc)}) on conflict (date) do update set doc = excluded.doc`; },
    async getJudge(date) { const r = await sql`select doc from quiz_judge where date = ${date}`; return r.length ? r[0].doc : null; },
    async setJudge(date, doc) { await sql`insert into quiz_judge (date, doc) values (${date}, ${sql.json(doc)}) on conflict (date) do update set doc = excluded.doc`; },
    async lock(date, secs) {
      const key = "judge:" + date;
      await sql`delete from quiz_locks where key = ${key} and expires_at < now()`;
      const r = await sql`insert into quiz_locks (key, expires_at) values (${key}, now() + make_interval(secs => ${secs})) on conflict do nothing returning key`;
      return r.length === 1;
    },
    async unlock(date) { await sql`delete from quiz_locks where key = ${"judge:" + date}`; },
    async load(d) {
      let n = { plays: 0, ratings: 0, appeals: 0, judge: 0, scores: 0 };
      for (const p of d.plays) n.plays += (await sql`insert into quiz_plays (date, player, doc) values (${p.date}, ${p.player}, ${sql.json(p)}) on conflict do nothing returning 1`).length;
      for (const r of d.ratings) n.ratings += (await sql`insert into quiz_ratings (date, asker, doc) values (${r.date}, ${r.asker}, ${sql.json(r)}) on conflict do nothing returning 1`).length;
      for (const a of d.appeals) n.appeals += (await sql`insert into quiz_appeals (date, cid, answer, doc) values (${a.date}, ${a.cid}, ${a.t}, ${sql.json(a.meta)}) on conflict do nothing returning 1`).length;
      for (const j of d.judge) n.judge += (await sql`insert into quiz_judge (date, doc) values (${j.date}, ${sql.json(j.doc)}) on conflict do nothing returning 1`).length;
      for (const x of d.scores) n.scores += (await sql`insert into quiz_scores (date, doc) values (${x.date}, ${sql.json(x)}) on conflict do nothing returning 1`).length;
      return n;
    },
  };
  const wrapped = { name: s.name, ensure };
  for (const [k, fn] of Object.entries(s)) if (typeof fn === "function") wrapped[k] = async (...a) => { await ensure(); return fn(...a); };
  return wrapped;
}

function pgOpts(url) {
  const local = /localhost|127\.0\.0\.1/.test(url);
  // prepare:false so it also works through Supabase's connection pooler
  return { max: 3, prepare: false, idle_timeout: 20, connect_timeout: 10, ssl: local ? false : "require", onnotice: () => {} };
}

// ---------- pick a backend ----------

// Vercel's Supabase integration may add a custom prefix to every name (e.g. STORAGE_POSTGRES_URL).
const env = (name) => process.env[name] || Object.entries(process.env).find(([k, v]) => v && k.endsWith("_" + name))?.[1];

const sbUrl = env("SUPABASE_URL") || process.env.NEXT_PUBLIC_SUPABASE_URL;

// What kind of Supabase key is this? Only a server key (service_role / sb_secret_) may write,
// because the tables have row level security on. Never returns the key itself.
export function keyRole(k) {
  if (!k) return null;
  if (k.startsWith("sb_secret_")) return "server";
  if (k.startsWith("sb_publishable_")) return "public";
  try {
    const role = JSON.parse(Buffer.from(k.split(".")[1], "base64url").toString()).role;
    return role === "service_role" ? "server" : role === "anon" ? "public" : role || "unknown";
  } catch { return "unknown"; }
}
// Look at every Supabase key in the settings and prefer a server key, whatever its name.
const sbKeys = Object.entries(process.env).filter(([k, v]) => v && /SUPABASE.*KEY$/.test(k) && !/JWT/.test(k)).map(([, v]) => v);
const sbNamed = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || env("SUPABASE_SERVICE_ROLE_KEY") || env("SUPABASE_SECRET_KEY");
const sbKey = sbKeys.find((v) => keyRole(v) === "server") || sbNamed;
export const sbKeyRole = keyRole(sbKey);
const rUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const rToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

const pgUrl = process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL;

// Make sure the tables exist. Runs once per server start; creates them if they're missing.
export async function ensureTables(sb, url = pgUrl) {
  const probe = await sb.from("quiz_scores").select("date").limit(1);
  if (!probe.error) return "ok";
  if (!url) throw Object.assign(new Error("tables_missing"), { status: 503 });
  const sql = postgres(url, { max: 1, prepare: false, ssl: /localhost|127\.0\.0\.1|host=\//.test(url) ? false : "require", onnotice: () => {} });
  try {
    await sql.unsafe(SCHEMA);
    await sql.unsafe("notify pgrst, 'reload schema'");
  } finally { await sql.end({ timeout: 5 }); }
  // Supabase's API needs a moment to notice the new tables.
  for (let i = 0; i < 10; i++) {
    const r = await sb.from("quiz_scores").select("date").limit(1);
    if (!r.error) return "created";
    await new Promise((ok) => setTimeout(ok, 500));
  }
  throw Object.assign(new Error("tables_not_ready"), { status: 503 });
}

function withTables(sb, s) {
  let ready = null;
  const wrapped = { name: s.name, ensure: () => (ready ||= ensureTables(sb).catch((e) => { ready = null; throw e; })) };
  for (const [k, fn] of Object.entries(s)) if (typeof fn === "function") wrapped[k] = async (...a) => { await wrapped.ensure(); return fn(...a); };
  return wrapped;
}

const pgPooled = env("POSTGRES_URL") || process.env.DATABASE_URL;
export const pg = pgPooled ? pgStore(postgres(pgPooled, pgOpts(pgPooled)), env("POSTGRES_URL_NON_POOLING")) : null;

let sbClient = sbUrl && sbKey ? createClient(sbUrl, sbKey, { auth: { persistSession: false } }) : null;
export const supabase = sbClient ? withTables(sbClient, supabaseStore(sbClient)) : null;
export const redis = rUrl && rToken ? redisStore(new Redis({ url: rUrl, token: rToken, automaticDeserialization: false }))
  : !process.env.VERCEL ? redisStore(globalThis.__quizMem || (globalThis.__quizMem = new MemoryRedis())) : null;

// For tests: swap in another backend.
let override = null;
export function useStore(s) { override = s; }
export { supabaseStore, redisStore, MemoryRedis, withTables, pgStore, pgOpts };

export function store() {
  const s = override || pg || supabase || redis;
  if (!s) throw missing();
  return s;
}
