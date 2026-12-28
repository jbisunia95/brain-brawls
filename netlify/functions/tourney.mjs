// Brain Brawls tournaments: every topic gets a new 16-player knockout tournament every 5 minutes.
// Anyone can join; empty spots are filled with CPU players when it starts.
// Rounds: Round of 16, Quarterfinals, Semifinals, Final. Each match is 7 questions, like a live lobby match.
// The server times every round and scores every answer. CPU answers are worked out on the server from a
// fixed random seed, so every player sees the same CPU answers and the bracket can't be faked.
//
// Keys in the "tourneys" store (tid = subject~topic~startTime):
//   p/TID/PLAYER     a player who joined          q/TID        the 4 rounds x 7 questions
//   b/TID            the 16-slot bracket          w/TID/R      final results of round R
//   a/TID/R/PLAYER   that player's answers in round R (each player only writes their own)
import { getStore } from "@netlify/blobs";

const FAST = process.env.BB_TOURNEY_FAST === "1"; // only for local testing: shorter waits
const SUBJECTS = ["general", "ent", "math", "spelling", "grammar", "science", "history", "geography", "sports"];
const SLOT = FAST ? 30000 : 5 * 60000;  // a new tournament for each topic every 5 minutes
const CUTOFF = 8000;                    // joining closes this long before the start (then you join the next one)
const REVEAL = FAST ? 6000 : 15000;     // bracket reveal before the Round of 16
const ROUND = FAST ? 60000 : 120000;    // each knockout round gets this long (a match can't run longer)
const ROUNDS = 4, Q = 7, SIZE = 16;
const SHOW = 2000, TIME = 10000, GAP = 2500, GRACE = 1500, LATE = 400;
const ROUND_NAMES = ["Round of 16", "Quarterfinals", "Semifinals", "Final"];
const CPU_NAMES = ["Quizzy McQuizface", "Trivia Tron", "Byte Brawler", "Captain Clue", "Professor Pixel", "Sir Smarts", "Brainiac 5000", "Lady Logic", "The Know-Bot", "Dr. Doodle", "Ms. Factoid", "RoboRiddler", "Nerd Nugget", "Cosmo Quiz", "Mega Mind", "Turbo Thinker", "Answer Ant", "Sparky", "Clever Clover", "Bolt Bot", "Puzzle Panda", "Echo Owl", "Wiz Kid 9", "Neuron Ned"];
const CPU_ACC = [0.8, 0.7, 0.58, 0.48]; // chance a CPU gets a question right, by difficulty

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const validId = (id) => typeof id === "string" && /^[A-Za-z0-9-]{16,64}$/.test(id);
const str = (s, max) => typeof s === "string" && s.length > 0 && s.length <= max;
const levelOf = (xp) => Math.floor(Math.sqrt(xp / 50)) + 1;
const nextSlot = (now) => { let s = Math.ceil((now + 1) / SLOT) * SLOT; if (s - now < CUTOFF) s += SLOT; return s; };
const roundStart = (slot, r) => slot + REVEAL + r * ROUND;
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let a = hash(seed); return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const ptsFor = (right, ms, i) => (right ? Math.max(2, Math.ceil((20 * (TIME - ms)) / TIME)) * (i === Q - 1 ? 2 : 1) : 0);

function cleanQ(q) {
  if (!q || !str(q.q, 300) || !str(q.c, 120) || !Array.isArray(q.o)) return null;
  const tf = q.o.length === 2 && q.o[0] === "True" && q.o[1] === "False";
  if (!tf && q.o.length !== 4) return null;
  if (!q.o.every((o) => str(o, 120)) || new Set(q.o).size !== q.o.length || !q.o.includes(q.c)) return null;
  const c = { q: q.q, c: q.c, o: q.o, l: [0, 1, 2, 3].includes(q.l) ? q.l : 1 };
  if (q.f != null) { if (!str(q.f, 16)) return null; c.f = q.f; }
  if (q.img != null) { if (!str(q.img, 80) || !/^[^\s<>"\\/?#]+$/.test(q.img)) return null; c.img = q.img; }
  return c;
}

// A CPU's answer to question i: decided by a fixed seed, so everyone gets the same result.
function cpuAnswer(seed, i, open, q) {
  const r = rng(seed + ":" + i), ms = Math.round(FAST ? 800 + r() * 2200 : 2000 + r() * 6500), right = r() < CPU_ACC[q.l];
  let k = q.o.indexOf(q.c);
  if (!right) { const wrong = q.o.map((_, j) => j).filter((j) => j !== k); k = wrong[Math.floor(r() * wrong.length)]; }
  return { i, k, ms, pts: ptsFor(right, ms, i), at: open + ms };
}

// Plays out a match: when each question started, which answers count so far, and whether it's over.
// A side is { cpu: seed } or { ans: [...] }.
function sim(start, qs, A, B, now) {
  const rs = [], va = [], vb = [];
  let t = start;
  const pick = (side, i, open) => {
    if (side.cpu) { const c = cpuAnswer(side.cpu, i, open, qs[i]); return c.at <= now ? c : null; }
    return side.ans.find((x) => x.i === i) || null;
  };
  for (let i = 0; i < Q; i++) {
    rs[i] = t;
    const open = t + SHOW, deadline = open + TIME;
    const a = pick(A, i, open), b = pick(B, i, open);
    if (a) va.push(a);
    if (b) vb.push(b);
    let end;
    if (a && b) end = Math.max(a.at, b.at);
    else if (now > deadline + GRACE) end = deadline;
    else return { rs, cur: i, done: false, va, vb };
    t = end + GAP;
  }
  return { rs, cur: Q, done: true, endAt: t, va, vb };
}
const total = (l) => l.reduce((s, x) => s + (x.pts || 0), 0);
const timeUsed = (l) => { let s = 0; for (let i = 0; i < Q; i++) { const x = l.find((y) => y.i === i); s += x && x.k >= 0 ? x.ms : TIME; } return s; };

export default async (req) => {
  const store = getStore({ name: "tourneys", consistency: "strong" });
  const board = getStore({ name: "leaderboard", consistency: "strong" });
  const now = Date.now();
  const url = new URL(req.url);
  const player = async (id) => {
    const p = await board.get(`players/${id}`, { type: "json" });
    return p && p.norm ? { id, name: p.name, lv: levelOf(p.xp || 0) } : null;
  };
  const parseTid = (tid) => {
    const m = /^([a-z]+)~([a-z0-9]{1,30})~(\d{13})$/.exec(tid || "");
    return m && SUBJECTS.includes(m[1]) ? { sub: m[1], topic: m[2], slot: +m[3] } : null;
  };
  const listPlayers = async (tid) => {
    const { blobs } = await store.list({ prefix: `p/${tid}/` });
    const ps = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter(Boolean);
    return ps.sort((a, b) => a.at - b.at);
  };

  // The 16 slots: joined players placed at random, CPUs in the rest. Built once, after joining closes.
  const bracket = async (tid, slot) => {
    const have = await store.get(`b/${tid}`, { type: "json" });
    if (have) return have;
    const humans = (await listPlayers(tid)).slice(0, SIZE);
    const r = rng(tid + ":seats"), seats = [...Array(SIZE).keys()];
    for (let i = seats.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [seats[i], seats[j]] = [seats[j], seats[i]]; }
    const names = [...CPU_NAMES];
    for (let i = names.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [names[i], names[j]] = [names[j], names[i]]; }
    const slots = Array(SIZE).fill(null);
    humans.forEach((h, i) => { slots[seats[i]] = { id: h.id, name: h.name, lv: h.lv }; });
    let n = 0;
    for (let i = 0; i < SIZE; i++) if (!slots[i]) { slots[i] = { id: "cpu" + i, name: names[n++ % names.length], lv: 1 + Math.floor(r() * 9), cpu: true }; }
    const b = { slots };
    await store.setJSON(`b/${tid}`, b);
    return b;
  };
  const sideOf = async (tid, r, p) => (p.cpu ? { cpu: `${tid}:${r}:${p.id}` } : { ans: (await store.get(`a/${tid}/${r}/${p.id}`, { type: "json" })) || [] });

  // Final results of a round (only once it's over). Cached because it never changes.
  const results = async (tid, slot, qs, r, cache) => {
    if (cache[r]) return cache[r];
    if (now < roundStart(slot, r) + ROUND) return null;
    const have = await store.get(`w/${tid}/${r}`, { type: "json" });
    if (have) return (cache[r] = have);
    const parts = r === 0 ? (await bracket(tid, slot)).slots : (await results(tid, slot, qs, r - 1, cache)).winners;
    const matches = [], winners = [];
    for (let m = 0; m < parts.length / 2; m++) {
      const a = parts[2 * m], b = parts[2 * m + 1];
      const s = sim(roundStart(slot, r), qs[r], await sideOf(tid, r, a), await sideOf(tid, r, b), Infinity);
      const sa = total(s.va), sb = total(s.vb);
      let w = sa > sb ? 0 : sb > sa ? 1 : timeUsed(s.va) < timeUsed(s.vb) ? 0 : timeUsed(s.vb) < timeUsed(s.va) ? 1 : rng(`${tid}:${r}:${m}`)() < 0.5 ? 0 : 1;
      matches.push({ a, b, sa, sb, w });
      winners.push(w === 0 ? a : b);
    }
    const res = { matches, winners };
    await store.setJSON(`w/${tid}/${r}`, res);
    return (cache[r] = res);
  };
  const participants = async (tid, slot, qs, r, cache) => (r === 0 ? (await bracket(tid, slot)).slots : (await results(tid, slot, qs, r - 1, cache))?.winners);
  const currentRound = (slot) => (now < roundStart(slot, 0) ? -1 : Math.min(ROUNDS, Math.floor((now - roundStart(slot, 0)) / ROUND)));

  if (req.method === "GET") {
    const id = url.searchParams.get("id") || "";
    // Info about the next tournament for one topic.
    if (url.searchParams.has("topic")) {
      const sub = url.searchParams.get("sub"), topic = url.searchParams.get("topic");
      if (!SUBJECTS.includes(sub) || !/^[a-z0-9]{1,30}$/.test(topic || "")) return json({ error: "Bad topic" }, 400);
      const slot = nextSlot(now), tid = `${sub}~${topic}~${slot}`;
      const { blobs } = await store.list({ prefix: `p/${tid}/` });
      // a tournament this player is still in (started within the last few minutes)
      let mine = null;
      for (const back of [0, 1, 2, 3]) {
        const s2 = slot - SLOT * back, t2 = `${sub}~${topic}~${s2}`;
        if (s2 + REVEAL + ROUNDS * ROUND + 30000 < now) break;
        if (validId(id) && (await store.get(`p/${t2}/${id}`))) { mine = { tid: t2, slot: s2 }; break; }
      }
      return json({ now, slot, tid, count: Math.min(SIZE, blobs.length), size: SIZE, mine, roundLen: ROUND, reveal: REVEAL });
    }

    const tid = url.searchParams.get("tid") || "", t = parseTid(tid);
    if (!t) return json({ error: "Bad tournament" }, 400);
    const joined = validId(id) && !!(await store.get(`p/${tid}/${id}`));
    if (now < t.slot) {
      const ps = await listPlayers(tid);
      return json({ now, status: "waiting", tid, slot: t.slot, joined, size: SIZE, players: ps.slice(0, SIZE).map((p) => ({ name: p.name, lv: p.lv, me: p.id === id })) });
    }
    const qd = await store.get(`q/${tid}`, { type: "json" });
    if (!qd) return json({ now, status: "gone", tid });
    const qs = qd.qs, cache = {}, b = await bracket(tid, t.slot);
    const cur = currentRound(t.slot);
    const rounds = [];
    let alive = b.slots.some((p) => p.id === id), out = null, champion = null, match = null;
    for (let r = 0; r < ROUNDS; r++) {
      const parts = r <= Math.max(cur, 0) ? await participants(tid, t.slot, qs, r, cache) : null;
      if (!parts) { rounds.push(null); continue; }
      const res = await results(tid, t.slot, qs, r, cache);
      const tag = (p) => ({ name: p.name, lv: p.lv, cpu: !!p.cpu, me: p.id === id });
      rounds.push(Array.from({ length: parts.length / 2 }, (_, m) => {
        const x = res ? res.matches[m] : null;
        return { a: tag(parts[2 * m]), b: tag(parts[2 * m + 1]), sa: x ? x.sa : null, sb: x ? x.sb : null, w: x ? x.w : null };
      }));
      if (alive && res && !res.winners.some((p) => p.id === id)) { alive = false; out = r; }
      if (r === ROUNDS - 1 && res) champion = tag(res.winners[0]);
      // this player's match in the round being played now
      if (alive && r === cur && !res) {
        const idx = parts.findIndex((p) => p.id === id);
        if (idx >= 0) {
          const me = parts[idx], opp = parts[idx ^ 1], start = roundStart(t.slot, r);
          const s = sim(start, qs[r], await sideOf(tid, r, me), await sideOf(tid, r, opp), now);
          match = { r, start, qs: qs[r], opp: { name: opp.name, lv: opp.lv, cpu: !!opp.cpu }, ah: s.va, ag: s.vb, done: s.done };
        }
      }
    }
    return json({
      now, status: cur >= ROUNDS ? "done" : "live", tid, slot: t.slot, joined, round: cur, roundNames: ROUND_NAMES,
      roundStart: cur >= 0 && cur < ROUNDS ? roundStart(t.slot, cur) : null, nextAt: cur < ROUNDS ? roundStart(t.slot, cur + 1) : null,
      rounds, alive, out, champion, match,
    });
  }

  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  if (!validId(body.id)) return json({ error: "Bad player id" }, 400);

  if (body.act === "join") {
    const me = await player(body.id);
    if (!me) return json({ error: "Pick a player name first.", code: "claim" }, 409);
    if (!SUBJECTS.includes(body.sub) || !/^[a-z0-9]{1,30}$/.test(body.topic || "")) return json({ error: "Bad topic" }, 400);
    let slot = nextSlot(now), tid = `${body.sub}~${body.topic}~${slot}`;
    let { blobs } = await store.list({ prefix: `p/${tid}/` });
    if (!blobs.some((b) => b.key.endsWith("/" + body.id)) && blobs.length >= SIZE) { // full: take a seat in the one after
      slot += SLOT; tid = `${body.sub}~${body.topic}~${slot}`;
      ({ blobs } = await store.list({ prefix: `p/${tid}/` }));
      if (blobs.length >= SIZE) return json({ error: "Tournaments are full. Try again in a few minutes." }, 409);
    }
    if (!(await store.get(`q/${tid}`))) {
      if (!Array.isArray(body.qs) || body.qs.length !== ROUNDS) return json({ error: "Bad questions" }, 400);
      const qs = body.qs.map((r) => (Array.isArray(r) && r.length === Q ? r.map(cleanQ) : null));
      if (qs.some((r) => !r || r.some((q) => !q))) return json({ error: "Bad questions" }, 400);
      await store.setJSON(`q/${tid}`, { qs, by: body.id, at: now });
    }
    const had = await store.get(`p/${tid}/${body.id}`, { type: "json" });
    await store.setJSON(`p/${tid}/${body.id}`, { ...me, at: had ? had.at : now });
    return json({ ok: true, now, tid, slot });
  }

  const t = parseTid(body.tid);
  if (!t) return json({ error: "Bad tournament" }, 400);
  const tid = body.tid;

  if (body.act === "leave") {
    if (now < t.slot) await store.delete(`p/${tid}/${body.id}`);
    return json({ ok: true, now });
  }

  if (body.act === "answer") {
    const r = body.r, i = body.i, k = body.k;
    if (!Number.isInteger(r) || r < 0 || r >= ROUNDS || r !== currentRound(t.slot)) return json({ error: "Round is over", now }, 409);
    const qd = await store.get(`q/${tid}`, { type: "json" });
    if (!qd) return json({ error: "Tournament not found" }, 404);
    const cache = {}, parts = await participants(tid, t.slot, qd.qs, r, cache);
    const idx = parts ? parts.findIndex((p) => p.id === body.id) : -1;
    if (idx < 0) return json({ error: "You're not in this round" }, 403);
    const qs = qd.qs[r];
    if (!Number.isInteger(i) || i < 0 || i >= Q || !Number.isInteger(k) || k < -1 || k >= qs[i].o.length) return json({ error: "Bad answer" }, 400);
    const mineSide = await sideOf(tid, r, parts[idx]), s = sim(roundStart(t.slot, r), qs, mineSide, await sideOf(tid, r, parts[idx ^ 1]), now);
    if (s.cur !== i) return json({ error: "Round is over", now }, 409);
    if (mineSide.ans.some((x) => x.i === i)) return json({ ok: true, now });
    const open = s.rs[i] + SHOW, deadline = open + TIME;
    if (now < open - 300 || now > deadline + LATE) return json({ error: "Round is over", now }, 409);
    const ms = Math.min(TIME, Math.max(0, now - open)), pts = ptsFor(k >= 0 && qs[i].o[k] === qs[i].c, ms, i);
    mineSide.ans.push({ i, k, ms, pts, at: Math.min(now, deadline) });
    await store.setJSON(`a/${tid}/${r}/${body.id}`, mineSide.ans);
    return json({ ok: true, now, pts });
  }

  return json({ error: "Unknown request" }, 400);
};

export const config = { path: "/api/tourney" };
