// Brain Brawls live lobbies: create a game, wait for someone to join, then play head to head.
// Storage: Netlify Blobs. Each player only ever writes their own answer list, so two players
// answering at the same moment can never overwrite each other.
//
// Keys in the "lobbies" store:
//   m/CODE      the lobby: host, guest, topic, the 7 questions, start time
//   a/CODE/h    host's answers      a/CODE/g   guest's answers
//   open/CODE   listing card for the "Open lobbies" list, refreshed by the host while waiting
//   host/ID     the open lobby a player is hosting (so they only ever host one)
import { getStore } from "@netlify/blobs";

const SUBJECTS = ["general", "ent", "math", "spelling", "grammar", "science", "history", "geography", "sports"];
const ROUNDS = 7;
const SHOW_MS = 2000;    // question shows alone before the answers appear
const TIME = 10000;      // time to answer
const GAP = 2500;        // reveal pause between rounds
const GRACE = 1500;      // how long past the deadline before a missing answer counts as a timeout
const LATE = 400;        // answers this far past the deadline still count (network delay)
const START_IN = 4500;   // countdown after someone joins
const LIST_TTL = 45000;  // a waiting lobby drops off the Open list if its host stops checking in
const JOIN_TTL = 180000; // but its code still works this long (the host may be in another app sharing the invite)
const MAX_AGE = 30 * 60000;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const validId = (id) => typeof id === "string" && /^[A-Za-z0-9-]{16,64}$/.test(id);
const validCode = (c) => typeof c === "string" && /^[A-Z0-9]{4}$/.test(c);
const str = (s, max) => typeof s === "string" && s.length > 0 && s.length <= max;
const levelOf = (xp) => Math.floor(Math.sqrt(xp / 50)) + 1;

// Works out when each round started and which round is live. The browser runs the same rules.
export function schedule(start, ah, ag, now) {
  const rs = [];
  let t = start;
  for (let i = 0; i < ROUNDS; i++) {
    rs[i] = t;
    const a = ah.find((x) => x.i === i), b = ag.find((x) => x.i === i);
    const deadline = t + SHOW_MS + TIME;
    let end;
    if (a && b) end = Math.max(a.at, b.at);
    else if (now > deadline + GRACE) end = deadline;
    else return { rs, cur: i, done: false };
    t = end + GAP;
  }
  return { rs, cur: ROUNDS, done: true, endAt: t };
}

function cleanQs(qs) {
  if (!Array.isArray(qs) || qs.length !== ROUNDS) return null;
  const out = [];
  for (const q of qs) {
    if (!q || !str(q.q, 300) || !str(q.c, 120) || !Array.isArray(q.o)) return null;
    const tf = q.o.length === 2 && q.o[0] === "True" && q.o[1] === "False"; // true/false questions have two answers
    if (!tf && q.o.length !== 4) return null;
    if (!q.o.every((o) => str(o, 120)) || new Set(q.o).size !== q.o.length || !q.o.includes(q.c)) return null;
    const c = { q: q.q, c: q.c, o: q.o, l: [0, 1, 2, 3].includes(q.l) ? q.l : 1 };
    if (q.f != null) { if (!str(q.f, 16)) return null; c.f = q.f; }
    if (q.img != null) { if (!str(q.img, 80) || !/^[^\s<>"\\/?#]+$/.test(q.img)) return null; c.img = q.img; }
    out.push(c);
  }
  return out;
}

export default async (req) => {
  const store = getStore({ name: "lobbies", consistency: "strong" });
  const board = getStore({ name: "leaderboard", consistency: "strong" });
  const now = Date.now();
  const url = new URL(req.url);

  const getAns = async (code) => {
    const [h, g] = await Promise.all([store.get(`a/${code}/h`, { type: "json" }), store.get(`a/${code}/g`, { type: "json" })]);
    return { h: h || [], g: g || [] };
  };
  const player = async (id) => {
    const p = await board.get(`players/${id}`, { type: "json" });
    return p && p.norm ? { id, name: p.name, lv: levelOf(p.xp || 0) } : null;
  };

  if (req.method === "GET") {
    const id = url.searchParams.get("id") || "";

    if (url.searchParams.has("list")) {
      const { blobs } = await store.list({ prefix: "open/" });
      const cards = await Promise.all(blobs.slice(0, 40).map((b) => store.get(b.key, { type: "json" }).then((v) => [b.key, v])));
      const list = [];
      for (const [key, v] of cards) {
        if (!v || now - v.seen > JOIN_TTL || now - v.created > MAX_AGE) { await store.delete(key); continue; }
        if (v.hostId !== id && !v.private && now - v.seen <= LIST_TTL) list.push({ code: v.code, name: v.name, lv: v.lv, sub: v.sub, tname: v.tname, created: v.created });
      }
      list.sort((a, b) => b.created - a.created);
      return json({ now, lobbies: list.slice(0, 20) });
    }

    const code = (url.searchParams.get("code") || "").toUpperCase();
    if (!validCode(code)) return json({ error: "Bad code" }, 400);
    const m = await store.get(`m/${code}`, { type: "json" });
    if (!m) return json({ now, status: "gone" });
    const role = m.host.id === id ? "h" : m.guest && m.guest.id === id ? "g" : null;
    if (!m.start) {
      if (m.declined) return json({ now, status: "declined", code, role });
      const open = await store.get(`open/${code}`, { type: "json" });
      const stale = !open || now - open.seen > JOIN_TTL;
      return json({ now, status: stale ? "gone" : "open", code, role, host: m.host, sub: m.sub, topic: m.topic, tname: m.tname });
    }
    const ans = await getAns(code);
    const quit = ans.h.some((x) => x.quit) ? "h" : ans.g.some((x) => x.quit) ? "g" : null;
    const s = schedule(m.start, ans.h.filter((x) => !x.quit), ans.g.filter((x) => !x.quit), now);
    const rm = s.done || quit ? await store.get(`rm/${code}`, { type: "json" }) : null;
    return json({
      rematch: rm ? { code: rm.code, fromId: rm.fromId, fromName: rm.fromName, declined: !!rm.declined } : null,
      now, status: quit || s.done ? "done" : "live", quit, code, role, host: m.host, guest: m.guest,
      sub: m.sub, topic: m.topic, tname: m.tname, start: m.start,
      qs: role ? m.qs : undefined, ah: ans.h, ag: ans.g,
    });
  }

  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  if (!validId(body.id)) return json({ error: "Bad player id" }, 400);
  const code = String(body.code || "").toUpperCase();

  if (body.act === "create") {
    const me = await player(body.id);
    if (!me) return json({ error: "Pick a player name first.", code: "claim" }, 409);
    if (!SUBJECTS.includes(body.sub) || !str(body.topic, 30) || !str(body.tname, 60)) return json({ error: "Bad topic" }, 400);
    const qs = cleanQs(body.qs);
    if (!qs) return json({ error: "Bad questions" }, 400);
    const old = await store.get(`host/${body.id}`, { type: "json" });
    if (old) await Promise.all([store.delete(`open/${old.code}`), store.delete(`m/${old.code}`)]);
    let c = "";
    for (let k = 0; k < 20 && !c; k++) {
      const t = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
      if (!(await store.get(`m/${t}`))) c = t;
    }
    if (!c) return json({ error: "Busy. Try again." }, 503);
    await store.setJSON(`m/${c}`, { code: c, host: me, guest: null, sub: body.sub, topic: body.topic, tname: body.tname, qs, created: now, start: null });
    await store.setJSON(`open/${c}`, { code: c, hostId: me.id, name: me.name, lv: me.lv, sub: body.sub, tname: body.tname, created: now, seen: now });
    await store.setJSON(`host/${body.id}`, { code: c });
    return json({ ok: true, now, code: c });
  }

  if (!validCode(code)) return json({ error: "Bad code" }, 400);
  const m = await store.get(`m/${code}`, { type: "json" });
  if (!m) return json({ error: "That lobby is gone.", code: "gone" }, 404);

  if (body.act === "beat") { // host is still waiting
    if (m.host.id !== body.id || m.start) return json({ ok: true, now });
    const open = await store.get(`open/${code}`, { type: "json" });
    if (open) await store.setJSON(`open/${code}`, { ...open, seen: now });
    return json({ ok: true, now });
  }

  if (body.act === "join") {
    if (m.host.id === body.id) return json(m.start ? { ok: true, now } : { error: "That's your own lobby." }, m.start ? 200 : 409);
    if (m.invite && m.invite !== body.id) return json({ error: "That rematch is for someone else.", code: "gone" }, 403);
    if (m.guest) return json(m.guest.id === body.id ? { ok: true, now } : { error: "Someone already joined that lobby.", code: "full" }, m.guest.id === body.id ? 200 : 409);
    const open = await store.get(`open/${code}`, { type: "json" });
    if (!open || now - open.seen > JOIN_TTL) return json({ error: "That lobby is gone.", code: "gone" }, 404);
    const me = await player(body.id);
    if (!me) return json({ error: "Pick a player name first.", code: "claim" }, 409);
    await store.delete(`open/${code}`);
    m.guest = me;
    m.start = now + START_IN;
    await store.setJSON(`m/${code}`, m);
    const check = await store.get(`m/${code}`, { type: "json" }); // two people tapping Join at the same instant
    if (!check || !check.guest || check.guest.id !== body.id) return json({ error: "Someone already joined that lobby.", code: "full" }, 409);
    await store.delete(`host/${m.host.id}`);
    return json({ ok: true, now });
  }

  const role = m.host.id === body.id ? "h" : m.guest && m.guest.id === body.id ? "g" : null;

  // Rematch: either player of a finished match asks; the other gets a pop-up. `code` is the finished match.
  if (body.act === "rematch") {
    if (!role || !m.start) return json({ error: "Not in this match" }, 403);
    const rm = await store.get(`rm/${code}`, { type: "json" });
    if (rm && !rm.declined) return json(rm.fromId === body.id ? { ok: true, now, code: rm.code, waiting: true } : { ok: true, now, code: rm.code, join: true });
    const qs = cleanQs(body.qs);
    if (!qs) return json({ error: "Bad questions" }, 400);
    const me = (await player(body.id)) || (role === "h" ? m.host : m.guest), other = role === "h" ? m.guest : m.host;
    let c = "";
    for (let k = 0; k < 20 && !c; k++) {
      const t = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
      if (!(await store.get(`m/${t}`))) c = t;
    }
    if (!c) return json({ error: "Busy. Try again." }, 503);
    await store.setJSON(`m/${c}`, { code: c, host: me, guest: null, invite: other.id, rematchOf: code, sub: m.sub, topic: m.topic, tname: m.tname, qs, created: now, start: null });
    await store.setJSON(`open/${c}`, { code: c, hostId: me.id, name: me.name, lv: me.lv, sub: m.sub, tname: m.tname, created: now, seen: now, private: true });
    await store.setJSON(`rm/${code}`, { code: c, fromId: me.id, fromName: me.name, at: now });
    return json({ ok: true, now, code: c, waiting: true });
  }

  if (body.act === "decline") { // the invited player says no; `code` is the finished match
    const rm = await store.get(`rm/${code}`, { type: "json" });
    if (role && rm && rm.fromId !== body.id && !rm.declined) {
      await store.setJSON(`rm/${code}`, { ...rm, declined: true });
      const nm = await store.get(`m/${rm.code}`, { type: "json" });
      if (nm && !nm.start) { await store.setJSON(`m/${rm.code}`, { ...nm, declined: true }); await store.delete(`open/${rm.code}`); }
    }
    return json({ ok: true, now });
  }

  if (body.act === "leave") {
    if (role === "h" && !m.start) {
      if (m.rematchOf) { const rm = await store.get(`rm/${m.rematchOf}`, { type: "json" }); if (rm && rm.code === code) await store.setJSON(`rm/${m.rematchOf}`, { ...rm, declined: true }); }
      await Promise.all([store.delete(`open/${code}`), store.delete(`m/${code}`), store.delete(`host/${body.id}`)]);
    } else if (role && m.start) {
      const mine = (await store.get(`a/${code}/${role}`, { type: "json" })) || [];
      if (!mine.some((x) => x.quit)) { mine.push({ quit: true, at: now }); await store.setJSON(`a/${code}/${role}`, mine); }
    }
    return json({ ok: true, now });
  }

  if (body.act === "answer") {
    if (!role || !m.start) return json({ error: "Not in this match" }, 403);
    const i = body.i, k = body.k;
    if (!Number.isInteger(i) || i < 0 || i >= ROUNDS || !Number.isInteger(k) || k < -1 || k >= m.qs[i].o.length) return json({ error: "Bad answer" }, 400);
    const ans = await getAns(code);
    if (ans.h.some((x) => x.quit) || ans.g.some((x) => x.quit)) return json({ error: "Match over", now }, 409);
    const s = schedule(m.start, ans.h, ans.g, now);
    if (s.cur !== i) return json({ error: "Round is over", now }, 409);
    const mine = ans[role];
    if (mine.some((x) => x.i === i)) return json({ ok: true, now });
    const open = s.rs[i] + SHOW_MS, deadline = open + TIME;
    if (now < open - 300 || now > deadline + LATE) return json({ error: "Round is over", now }, 409);
    const ms = Math.min(TIME, Math.max(0, now - open)), q = m.qs[i];
    const right = k >= 0 && q.o[k] === q.c;
    const pts = right ? Math.max(2, Math.ceil((20 * (TIME - ms)) / TIME)) * (i === ROUNDS - 1 ? 2 : 1) : 0;
    mine.push({ i, k, ms, pts, at: Math.min(now, deadline) });
    await store.setJSON(`a/${code}/${role}`, mine);
    return json({ ok: true, now, pts });
  }

  return json({ error: "Unknown request" }, 400);
};

export const config = { path: "/api/lobby" };
