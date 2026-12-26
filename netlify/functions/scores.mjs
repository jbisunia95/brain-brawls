// BrainBrawl leaderboard: GET returns the boards, POST records a finished match.
// Storage: Netlify Blobs (no extra service or account needed).
import { getStore } from "@netlify/blobs";

const SUBJECTS = ["general", "math", "spelling", "grammar", "science", "history", "geography", "sports"];
const MAX_SCORE = 160;        // 6 rounds x 20 points + bonus round x 40
const MIN_GAP_MS = 15_000;    // a real match can't finish faster than this
const MAX_PER_HOUR = 40;      // per device
const BOARD_SIZE = 50;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

// ISO week label in UTC, e.g. "2026-W49". Weekly scores reset when this changes.
function weekKey(d = new Date()) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}

const cleanName = (n) => String(n ?? "").replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 18);
// "Mike", "mike", "M i k e" and "Mike!" all count as the same name.
const normName = (n) => cleanName(n).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const RESERVED = ["guest", "admin", "administrator", "moderator", "brainbrawl", "brainbrawls", "you", "anonymous"];
const validId = (id) => typeof id === "string" && /^[A-Za-z0-9-]{16,64}$/.test(id);
const levelOf = (xp) => Math.floor(Math.sqrt(xp / 50)) + 1;

export default async (req) => {
  const store = getStore({ name: "leaderboard", consistency: "strong" });

  if (req.method === "GET") {
    const myId = new URL(req.url).searchParams.get("id");
    const board = (await store.get("board", { type: "json" })) || {};
    const wk = weekKey();
    const rows = Object.entries(board).map(([id, p]) => ({
      name: p.name,
      xp: p.xp,
      level: levelOf(p.xp),
      matches: p.matches,
      wins: p.wins,
      weekXp: p.weekKey === wk ? p.weekXp : 0,
      me: id === myId,
    }));
    const ranked = (key) => rows.filter((r) => r[key] > 0).sort((a, b) => b[key] - a[key]);
    const all = ranked("xp"), weekly = ranked("weekXp");
    const rankOf = (list) => { const i = list.findIndex((r) => r.me); return i < 0 ? null : { rank: i + 1, ...list[i] }; };
    return json({
      week: wk,
      players: rows.filter((r) => r.xp > 0).length,
      all: all.slice(0, BOARD_SIZE),
      weekly: weekly.slice(0, BOARD_SIZE),
      meAll: rankOf(all),
      meWeekly: rankOf(weekly),
    });
  }

  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  if (!validId(body.id)) return json({ error: "Bad player id" }, 400);

  const key = `players/${body.id}`;
  const now = Date.now();
  const wk = weekKey();
  let p = await store.get(key, { type: "json" });

  if (body.type === "claim") {
    // Reserve a name for this device. Each name can belong to only one player.
    const name = cleanName(body.name);
    const norm = normName(name);
    if (norm.length < 2) return json({ error: "Use at least 2 letters or numbers." }, 400);
    if (RESERVED.includes(norm)) return json({ error: "That name isn't available. Try another." }, 409);
    const owner = await store.get(`names/${norm}`, { type: "json" });
    if (owner && owner.id !== body.id) return json({ error: `"${name}" is already taken. Try another.` }, 409);
    p = p || { xp: 0, matches: 0, wins: 0, weekKey: wk, weekXp: 0, recent: [] };
    await store.setJSON(`names/${norm}`, { id: body.id, at: now });
    if (p.norm && p.norm !== norm) await store.delete(`names/${p.norm}`); // free the old name
    p.name = name;
    p.norm = norm;
  } else if (body.type === "match") {
    if (!p || !p.norm) return json({ error: "Pick a player name first.", code: "claim" }, 409);
    const { score, level, subject, result } = body;
    if (!Number.isInteger(score) || score < 0 || score > MAX_SCORE) return json({ error: "Bad score" }, 400);
    if (!SUBJECTS.includes(subject) || ![0, 1, 2, 3].includes(level)) return json({ error: "Bad match" }, 400);
    if (!["win", "loss", "draw"].includes(result)) return json({ error: "Bad result" }, 400);

    p.recent = (p.recent || []).filter((t) => now - t < 3_600_000);
    if (p.recent.length && now - p.recent[p.recent.length - 1] < MIN_GAP_MS) return json({ error: "Too fast" }, 429);
    if (p.recent.length >= MAX_PER_HOUR) return json({ error: "Too many matches this hour" }, 429);
    p.recent.push(now);

    const gain = score + (result === "win" ? 50 : result === "draw" ? 20 : 0);
    p.xp += gain;
    p.matches += 1;
    if (result === "win") p.wins += 1;
    if (p.weekKey !== wk) { p.weekKey = wk; p.weekXp = 0; }
    p.weekXp += gain;
  } else {
    return json({ error: "Unknown request" }, 400);
  }

  // The player's own record is the source of truth; the shared board is a summary of everyone.
  await store.setJSON(key, p);
  const board = (await store.get("board", { type: "json" })) || {};
  board[body.id] = { name: p.name, xp: p.xp, matches: p.matches, wins: p.wins, weekKey: p.weekKey, weekXp: p.weekXp };
  await store.setJSON("board", board);

  return json({ ok: true, xp: p.xp, level: levelOf(p.xp) });
};

export const config = { path: "/api/scores" };
