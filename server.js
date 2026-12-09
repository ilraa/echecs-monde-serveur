// ECHECS MONDE — serveur mondial.
//   EN LIGNE : recherche de partie sans classement (juste un pseudo).
//   RANKED : 1 contre 1. Victoire par mat +3, defaite par mat -1,
//            victoire par abandon / deconnexion / temps +2, defaite par abandon / deconnexion / temps -3.
//   DUO    : 2 contre 2 avec ton pote (groupe par code). Les coequipiers jouent chacun leur tour,
//            celui qui attend peut conseiller (chat + coup propose) — seulement entre coequipiers.
// Aucune dependance : Node.js 18+.   Lancer :  node server.js   (port : variable PORT, defaut 8080)
"use strict";
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const ia = require("./ia.js"); // BEBE IA : l'IA que tout le monde peut eduquer
const IA_PAGE = path.join(__dirname, "ia.html");
const IA_FILE = process.env.IA_FILE || path.join(__dirname, "bebeia.json");
const IA_ADMIN_KEY = process.env.IA_ADMIN_KEY || "";

const PORT = process.env.PORT || 8080;
const HOST = process.env.HOST || "0.0.0.0";
const DATA = process.env.DATA_FILE || path.join(__dirname, "data.json");
const TIME = 600; // 10 minutes par camp
const PTS = { mateWin: 3, mateLoss: -1, ffWin: 2, ffLoss: -3 };
// le decor de la partie en ligne : un pays au hasard, le meme pour tout le monde
const SCENES = ["paris", "londres", "newyork", "rio", "lecaire", "moscou", "reykjavik", "chennai", "tokyo", "buenosaires"];

// ---------------------------------------------------------------- donnees
// Sur internet : base Supabase (variables SUPABASE_URL et SUPABASE_SERVICE_KEY sur Render).
// Sinon (test chez toi) : fichier data.json a cote du serveur.
const SB_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SB_KEY = process.env.SUPABASE_SERVICE_KEY || "";
const USE_DB = !!(SB_URL && SB_KEY);
let players = {}; // id -> {name, pts, games, w, l, d, avatar, color, country, salt, hash, tokens}
const byName = new Map(); // pseudo en minuscules -> id
const byToken = new Map(); // jeton -> id
function indexPlayer(id) {
  const p = players[id];
  if (p.name) byName.set(p.name.toLowerCase(), id);
  for (const tk of p.tokens || []) byToken.set(tk, id);
}
async function loadAll() {
  if (USE_DB) {
    const r = await fetch(SB_URL + "/rest/v1/joueurs?select=id,data", { headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY } });
    if (!r.ok) throw new Error("Supabase " + r.status + " " + (await r.text()));
    for (const row of await r.json()) { if (row.id === "__bebeia__") ia.load(row.data); else players[row.id] = row.data; }
  } else {
    try { players = JSON.parse(fs.readFileSync(DATA, "utf8")); } catch (e) { players = {}; }
    try { ia.load(JSON.parse(fs.readFileSync(IA_FILE, "utf8"))); } catch (e) { ia.load(null); }
  }
  for (const id in players) indexPlayer(id);
  console.log("joueurs charges :", Object.keys(players).length, USE_DB ? "(Supabase)" : "(fichier)");
}
// sauvegarde du cerveau de BEBE IA (Supabase si dispo, sinon fichier)
ia.setSaver(async (data) => {
  if (USE_DB) {
    try {
      await fetch(SB_URL + "/rest/v1/joueurs", { method: "POST", headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify([{ id: "__bebeia__", data }]) });
    } catch (e) { console.error("sauvegarde ia", e.message); }
  } else {
    fs.writeFile(IA_FILE + ".tmp", JSON.stringify(data), (err) => { if (!err) fs.rename(IA_FILE + ".tmp", IA_FILE, () => {}); });
  }
});
const dirty = new Set();
let saveTimer = null;
function save(id) {
  if (id) dirty.add(id); else for (const k in players) dirty.add(k);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 800);
}
async function flush() {
  if (USE_DB) {
    const rows = [...dirty].filter((id) => players[id]).map((id) => ({ id, data: players[id] }));
    dirty.clear();
    if (!rows.length) return;
    try {
      const r = await fetch(SB_URL + "/rest/v1/joueurs", {
        method: "POST",
        headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(rows),
      });
      if (!r.ok) { console.error("sauvegarde", r.status, await r.text()); for (const x of rows) dirty.add(x.id); setTimeout(flush, 5000); }
    } catch (e) { console.error("sauvegarde", e.message); for (const x of rows) dirty.add(x.id); setTimeout(flush, 5000); }
  } else {
    dirty.clear();
    fs.writeFile(DATA + ".tmp", JSON.stringify(players), (err) => { if (!err) fs.rename(DATA + ".tmp", DATA, () => {}); });
  }
}

// ---------------------------------------------------------------- comptes
function hashPw(pw, salt) { return crypto.scryptSync(pw, salt, 32).toString("hex"); }
function newToken(id) {
  const tk = crypto.randomBytes(24).toString("hex");
  const p = players[id];
  p.tokens = (p.tokens || []).concat(tk).slice(-5); // 5 appareils max
  byToken.clear(); for (const k in players) for (const t of players[k].tokens || []) byToken.set(t, k);
  return tk;
}
function tooMany(c) {
  const now = Date.now();
  c.tries = (c.tries || []).filter((x) => now - x < 60000);
  c.tries.push(now);
  return c.tries.length > 6;
}
function signIn(c, id, tk) {
  c.uid = id;
  c.name = players[id].name;
  wsSend(c, { t: "auth", ok: true, token: tk, name: c.name, ...info(c), avatar: players[id].avatar || 0, color: players[id].color === undefined ? 2 : players[id].color, country: players[id].country || "--", prog: players[id].prog || null });
}
function profile(c) {
  const p = players[c.uid];
  if (p.pts === undefined) p.pts = 0;
  return p;
}

// ---------------------------------------------------------------- websocket minimal (RFC 6455)
const clients = new Set();
function wsSend(c, obj) {
  if (!c || c.closed) return;
  const data = Buffer.from(JSON.stringify(obj));
  let head;
  if (data.length < 126) head = Buffer.from([0x81, data.length]);
  else if (data.length < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(data.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(data.length), 2); }
  try { c.sock.write(Buffer.concat([head, data])); } catch (e) {}
}
function onFrames(c, chunk) {
  c.buf = Buffer.concat([c.buf, chunk]);
  if (c.buf.length > 65536) return c.sock.destroy();
  while (c.buf.length >= 2) {
    const op = c.buf[0] & 0x0f;
    const masked = c.buf[1] & 0x80;
    let len = c.buf[1] & 0x7f;
    let off = 2;
    if (len === 126) { if (c.buf.length < 4) return; len = c.buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (c.buf.length < 10) return; len = Number(c.buf.readBigUInt64BE(2)); off = 10; }
    if (len > 8192) return c.sock.destroy();
    const need = off + (masked ? 4 : 0) + len;
    if (c.buf.length < need) return;
    let payload = c.buf.slice(off + (masked ? 4 : 0), need);
    if (masked) { const mask = c.buf.slice(off, off + 4); payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4])); }
    c.buf = c.buf.slice(need);
    if (op === 0x8) { c.sock.end(); return; }
    if (op === 0x9) { try { c.sock.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload])); } catch (e) {} continue; }
    if (op === 0x1) {
      let msg; try { msg = JSON.parse(payload.toString("utf8")); } catch (e) { continue; }
      if (msg && typeof msg === "object") { try { handle(c, msg); } catch (e) { console.error(e); } }
    }
  }
}
function sendJson(res, code, obj) { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); }
function clientIp(req) { return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "?").split(",")[0].trim(); }
function readBody(req, cb) {
  let body = ""; let big = false;
  req.on("data", (d) => { body += d; if (body.length > 4000) { big = true; req.destroy(); } });
  req.on("end", () => { if (big) return; let j = null; try { j = JSON.parse(body || "{}"); } catch (e) {} cb(j && typeof j === "object" ? j : {}); });
}
// BEBE IA : le site et ses actions
function iaRoute(req, res) {
  const url = new URL(req.url, "http://x");
  const ip = clientIp(req);
  if (req.method === "GET" && (url.pathname === "/ia" || url.pathname === "/ia/")) {
    fs.readFile(IA_PAGE, (err, buf) => {
      if (err) { res.writeHead(500); return res.end("page introuvable"); }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
      res.end(buf);
    });
    return true;
  }
  if (req.method === "GET" && url.pathname === "/ia/stats") { sendJson(res, 200, ia.stats()); return true; }
  if (req.method === "GET" && url.pathname === "/ia/mod") {
    fs.readFile(path.join(__dirname, "ia_mod.html"), (err, buf) => { res.writeHead(err ? 500 : 200, { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex" }); res.end(err ? "" : buf); });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/ia/msg") {
    readBody(req, (b) => {
      if (ia.limited(ip, "msg", 200)) return sendJson(res, 429, { ok: false, e: "trop" });
      sendJson(res, 200, ia.message(b.text, ip));
    });
    return true;
  }
  // moderation : seulement avec la cle secrete (variable IA_ADMIN_KEY sur Render)
  if (url.pathname.startsWith("/ia/admin")) {
    const key = req.headers["x-admin-key"] || "";
    const okKey = IA_ADMIN_KEY && key.length === IA_ADMIN_KEY.length && crypto.timingSafeEqual(Buffer.from(key), Buffer.from(IA_ADMIN_KEY));
    if (ia.limited(ip, "admin", 200)) { sendJson(res, 429, { ok: false }); return true; }
    if (!okKey) { sendJson(res, 403, { ok: false, e: "cle" }); return true; }
    if (req.method === "GET") { sendJson(res, 200, { ok: true, list: ia.adminList() }); return true; }
    readBody(req, (b) => sendJson(res, 200, ia.adminHide(b.id, b.hide)));
    return true;
  }
  return false;
}
const server = http.createServer((req, res) => {
  if (req.url.startsWith("/ia") && iaRoute(req, res)) return;
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Access-Control-Allow-Origin": "*" });
  res.end("ECHECS MONDE - serveur OK - " + online() + " joueurs en ligne\n");
});
server.on("upgrade", (req, sock) => {
  const key = req.headers["sec-websocket-key"];
  if (!key) return sock.destroy();
  const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
  sock.setNoDelay(true);
  const c = { sock, buf: Buffer.alloc(0), uid: null, name: "", game: null, party: null, closed: false, chatT: [] };
  clients.add(c);
  sock.on("data", (d) => onFrames(c, d));
  const bye = () => { if (!c.closed) { c.closed = true; clients.delete(c); leave(c); } };
  c.seen = Date.now();
  sock.on("data", () => { c.seen = Date.now(); });
  sock.on("close", bye);
  sock.on("error", bye);
});

// ---------------------------------------------------------------- outils
function cleanName(n) { n = String(n || "").slice(0, 16); return /^[A-Za-z0-9_]{3,16}$/.test(n) ? n : ""; }
function online() { let n = 0; for (const c of clients) if (c.uid) n++; return n; }
const TIERS = [[0, "BRONZE"], [30, "ARGENT"], [80, "OR"], [150, "PLATINE"], [250, "DIAMANT"], [400, "CHAMPION"], [600, "GRAND CHAMPION"]];
function tier(pts) { let t = TIERS[0][1]; for (const [m, n] of TIERS) if (pts >= m) t = n; return t; }
function info(c) { const p = players[c.uid]; return { pts: p ? p.pts : 0, games: p ? p.games : 0, rank: tier(p ? p.pts : 0) }; }
const BAD = /(fuck|shit|bitch|pute|salope|connard|encul|nique|ntm|pd\b|fdp|nazi|hitler|negro|nigg)/i;

// ---------------------------------------------------------------- groupes (duo)
const parties = new Map(); // code -> {code, members:[c], leader}
function newCode() { let s; do { s = ""; for (let i = 0; i < 5; i++) s += "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]; } while (parties.has(s)); return s; }
function partyUpdate(p) {
  for (const m of p.members) wsSend(m, { t: "party", code: p.code, kind: p.kind, max: p.max, time: p.time, color: p.color, scene: p.scene, members: p.members.map((x) => x.name), leader: p.leader.name, me_leader: m === p.leader });
}
function leaveParty(c) {
  const p = c.party; if (!p) return;
  c.party = null;
  p.members = p.members.filter((m) => m !== c);
  const qi = duoQueue.indexOf(p); if (qi >= 0) duoQueue.splice(qi, 1);
  if (p.members.length === 0) { parties.delete(p.code); return; }
  p.leader = p.members[0];
  partyUpdate(p);
}

// ---------------------------------------------------------------- messages
const queue = [];
const cqueue = [];
const duoQueue = [];
const soloDuo = []; // 2V2 PUBLIC : joueurs seuls, equipes faites au hasard
const games = new Set();

function handle(c, m) {
  switch (m.t) {
    case "hello": {
      // le jeu se reconnecte avec son jeton ; sans jeton = invite (pas de ranked ni de duo)
      const id = byToken.get(String(m.token || ""));
      if (id && players[id]) {
        c.uid = id; c.name = players[id].name;
        const look = m.look || {};
        players[id].avatar = Math.max(0, Math.min(5, look.avatar | 0));
        players[id].color = Math.max(0, Math.min(7, look.color | 0));
        players[id].country = /^[A-Z-]{2}$/.test(String(look.country || "")) ? look.country : (players[id].country || "--");
        save(id);
      } else {
        // invite : juste un pseudo (pour la recherche de partie sans classement)
        c.uid = null;
        c.name = cleanName(m.name) && !BAD.test(m.name) ? cleanName(m.name) : "";
        c.guest = c.guest || crypto.randomBytes(8).toString("hex");
      }
      wsSend(c, { t: "welcome", logged: !!c.uid, name: c.name, ...info(c), online: online(), prog: c.uid ? (players[c.uid].prog || null) : null });
      break;
    }
    case "prog_set": {
      // la progression du joueur (World Tour, Elo, niveau...) suit son compte sur tous ses PC
      if (!c.uid || !m.prog || typeof m.prog !== "object" || Array.isArray(m.prog)) return;
      const txt = JSON.stringify(m.prog);
      if (txt.length > 4000) return;
      players[c.uid].prog = JSON.parse(txt);
      save(c.uid);
      break;
    }
    case "qchat": {
      // chat rapide : messages tout faits, pour toutes les parties en ligne
      const g = c.game; if (!g) return;
      const id = m.id | 0; if (id < 0 || id > 7) return;
      const now = Date.now(); c.chatT = c.chatT.filter((x) => now - x < 10000);
      if (c.chatT.length >= 6) return; c.chatT.push(now);
      for (const p of allOf(g)) wsSend(p, { t: "qchat", from: c.name, id });
      break;
    }
    case "party_set": {
      // PRIVATE CHESS : le chef regle la partie (temps, sa couleur, decor)
      const p = c.party; if (!p || p.leader !== c || p.kind === "duo") return;
      if ([0, 180, 300, 600, 900].includes(m.time)) p.time = m.time;
      if (["random", "w", "b"].includes(m.color)) p.color = m.color;
      if (m.scene === "random" || SCENES.includes(m.scene)) p.scene = m.scene;
      partyUpdate(p); break;
    }
    case "party_chat": {
      // chat du salon prive : seulement entre les amis du salon
      const p = c.party; if (!p || p.kind === "duo") return;
      const now = Date.now(); c.chatT = c.chatT.filter((x) => now - x < 10000);
      if (c.chatT.length >= 6) return; c.chatT.push(now);
      let text = String(m.text || "").replace(/[\u0000-\u001f]/g, "").slice(0, 120).trim();
      if (!text) return;
      if (BAD.test(text)) text = "***";
      for (const x of p.members) wsSend(x, { t: "party_chat", from: c.name, text });
      break;
    }
    case "register": {
      if (tooMany(c)) return wsSend(c, { t: "auth", ok: false, e: "too_many" });
      const n = cleanName(m.name), pw = String(m.pw || "");
      if (!n) return wsSend(c, { t: "auth", ok: false, e: "bad_name" });
      if (BAD.test(n)) return wsSend(c, { t: "auth", ok: false, e: "bad_name" });
      if (pw.length < 6 || pw.length > 64) return wsSend(c, { t: "auth", ok: false, e: "bad_pw" });
      if (byName.has(n.toLowerCase())) return wsSend(c, { t: "auth", ok: false, e: "taken" });
      const id = crypto.randomBytes(16).toString("hex");
      const salt = crypto.randomBytes(16).toString("hex");
      players[id] = { name: n, pts: 0, games: 0, w: 0, l: 0, d: 0, avatar: 0, color: 2, country: "--", salt, hash: hashPw(pw, salt), tokens: [], created: Date.now() };
      indexPlayer(id);
      const tk = newToken(id);
      save(id);
      signIn(c, id, tk);
      console.log("nouveau compte", n);
      break;
    }
    case "login": {
      if (tooMany(c)) return wsSend(c, { t: "auth", ok: false, e: "too_many" });
      const id = byName.get(String(m.name || "").toLowerCase());
      const p = id && players[id];
      const pw = String(m.pw || "").slice(0, 64);
      if (!p || !p.hash || !crypto.timingSafeEqual(Buffer.from(hashPw(pw, p.salt), "hex"), Buffer.from(p.hash, "hex")))
        return wsSend(c, { t: "auth", ok: false, e: "wrong" });
      const tk = newToken(id);
      save(id);
      signIn(c, id, tk);
      break;
    }
    case "logout": {
      const id = c.uid;
      if (id && players[id]) { players[id].tokens = (players[id].tokens || []).filter((x) => x !== String(m.token || "")); byToken.delete(String(m.token || "")); save(id); }
      c.uid = null; c.name = "";
      wsSend(c, { t: "welcome", logged: false, name: "", ...info(c), online: online() });
      break;
    }
    case "queue_casual": {
      // RECHERCHE DE PARTIE : pas de points, pas besoin de compte
      if (!c.name) return wsSend(c, { t: "need_name" });
      if (c.game || cqueue.includes(c)) return;
      cqueue.push(c); wsSend(c, { t: "waiting" }); matchCasual(); break;
    }
    case "queue": {
      if (!c.uid) return wsSend(c, { t: "need_account" });
      if (c.game || queue.includes(c)) return;
      for (const o of queue) if (o.uid === c.uid) return;
      queue.push(c); wsSend(c, { t: "waiting" }); matchRanked(); break;
    }
    case "cancel": {
      const i = queue.indexOf(c); if (i >= 0) queue.splice(i, 1);
      const j = cqueue.indexOf(c); if (j >= 0) cqueue.splice(j, 1);
      const k = soloDuo.indexOf(c); if (k >= 0) { soloDuo.splice(k, 1); soloWaiting(); }
      if (c.party) { const qi = duoQueue.indexOf(c.party); if (qi >= 0) { duoQueue.splice(qi, 1); for (const mm of c.party.members) wsSend(mm, { t: "duo_cancel" }); } }
      break;
    }
    case "party_create": {
      if (!c.name) return wsSend(c, { t: "need_name" });
      if (c.game) return;
      leaveParty(c);
      // kind : "duo" (groupe pour le 2V2 public), "p1v1" ou "p2v2" (partie privee avec code)
      const kind = ["p1v1", "p2v2"].includes(m.kind) ? m.kind : "duo";
      const p = { code: newCode(), members: [c], leader: c, kind, max: kind === "p2v2" ? 4 : 2, time: 600, color: "random", scene: "random" };
      parties.set(p.code, p); c.party = p; partyUpdate(p); break;
    }
    case "party_join": {
      if (!c.name) return wsSend(c, { t: "need_name" });
      if (c.game) return;
      const p = parties.get(String(m.code || "").toUpperCase());
      if (!p) return wsSend(c, { t: "party_error", e: "code" });
      if (p.members.length >= p.max) return wsSend(c, { t: "party_error", e: "full" });
      if (p.members.includes(c)) return;
      leaveParty(c);
      p.members.push(c); c.party = p; partyUpdate(p); break;
    }
    case "party_leave": leaveParty(c); wsSend(c, { t: "party", code: "", members: [], leader: "" }); break;
    case "queue_duo": {
      const p = c.party;
      if (!p || p.leader !== c || p.members.length !== 2 || duoQueue.includes(p) || p.members.some((x) => x.game)) return;
      duoQueue.push(p);
      for (const mm of p.members) wsSend(mm, { t: "waiting" });
      matchDuo(); break;
    }
    case "party_start": {
      // PRIVATE CHESS : le chef lance quand tout le monde est la
      const p = c.party;
      if (!p || p.leader !== c || p.kind === "duo" || p.members.length !== p.max || p.members.some((x) => x.game)) return;
      const ms = p.members.slice();
      const opts = { chat: true, priv: true, time: p.time, scene: p.scene === "random" ? null : p.scene };
      // ms[0] = le chef : il prend la couleur choisie
      const leaderWhite = p.color === "w" || (p.color === "random" && Math.random() < 0.5);
      if (p.kind === "p1v1") { if (!leaderWhite) ms.reverse(); newGame([ms[0]], [ms[1]], false, true, opts); }
      else if (leaderWhite) newGame([ms[0], ms[1]], [ms[2], ms[3]], true, true, opts);
      else newGame([ms[2], ms[3]], [ms[0], ms[1]], true, true, opts);
      break;
    }
    case "queue_duo_solo": {
      if (!c.name) return wsSend(c, { t: "need_name" });
      if (c.game || soloDuo.includes(c)) return;
      soloDuo.push(c); matchSoloDuo(); break;
    }
    case "top": sendTop(c); break;
    case "move": {
      const g = c.game; if (!g || g.done) return;
      const side = sideOf(g, c);
      if (side !== g.turn) return;
      if (g.duo && activeOf(g, side) !== c) return; // pas ton tour dans l'equipe
      const uci = String(m.uci || "");
      if (!/^[a-h][1-8][a-h][1-8][nbrq]?$/.test(uci)) return;
      tick(g); if (g.done) return;
      g.teamMoves[side]++;
      g.turn = 1 - g.turn; g.last = Date.now(); g.moves.push(uci);
      for (const p of allOf(g)) if (p !== c) wsSend(p, { t: "move", uci, clock: g.clock });
      wsSend(c, { t: "clock", clock: g.clock });
      if (g.duo) sendDuoTurn(g);
      break;
    }
    case "over": {
      const g = c.game; if (!g || g.done) return;
      const r = ["1-0", "0-1", "1/2"].includes(m.r) ? m.r : null; if (!r) return;
      const side = sideOf(g, c);
      if (g.claims[side] === null) g.claims[side] = r;
      const a = g.claims[0], b = g.claims[1];
      if (a !== null && b !== null) {
        if (a === b) finish(g, a, a === "1/2" ? "draw" : "mate");
        else finish(g, null, "disagree");
      } else if (!g.claimTimer) {
        g.claimTimer = setTimeout(() => { if (!g.done) finish(g, null, "disagree"); }, 8000);
      }
      break;
    }
    case "resign": { const g = c.game; if (!g || g.done) return; finish(g, sideOf(g, c) === 0 ? "0-1" : "1-0", "resign"); break; }
    case "illegal": { const g = c.game; if (!g || g.done) return; finish(g, null, "illegal"); break; }
    case "chat": {
      // seulement entre coequipiers d'un duo
      const g = c.game; if (!g || !g.chat) return;
      const now = Date.now(); c.chatT = c.chatT.filter((x) => now - x < 10000);
      if (c.chatT.length >= 6) return; c.chatT.push(now);
      let text = String(m.text || "").replace(/[\u0000-\u001f]/g, "").slice(0, 120).trim();
      if (!text) return;
      if (BAD.test(text)) text = "***";
      // partie privee : tout le monde (ce sont des amis) ; sinon seulement le coequipier
      const to = g.priv ? allOf(g) : [mateOf(g, c), c];
      for (const p of to) wsSend(p, { t: "chat", from: c.name, text });
      break;
    }
    case "suggest": {
      const g = c.game; if (!g || !g.duo) return;
      const uci = String(m.uci || ""); if (!/^[a-h][1-8][a-h][1-8][nbrq]?$/.test(uci)) return;
      wsSend(mateOf(g, c), { t: "suggest", uci, from: c.name }); break;
    }
  }
}

// ---------------------------------------------------------------- parties
function sideOf(g, c) { return g.teams[0].includes(c) ? 0 : 1; }
function allOf(g) { return g.teams[0].concat(g.teams[1]); }
function activeOf(g, side) { const t = g.teams[side]; return t[g.teamMoves[side] % t.length]; }
function mateOf(g, c) { const t = g.teams[sideOf(g, c)]; return t.find((x) => x !== c); }
function sendDuoTurn(g) {
  for (const p of allOf(g)) {
    const s = sideOf(g, p);
    wsSend(p, { t: "duo_turn", active: activeOf(g, s).name, me: activeOf(g, s) === p });
  }
}

function newGame(teamW, teamB, duo, casual = false, opts = {}) {
  // chat : seulement entre amis (groupe ou partie privee), jamais avec des inconnus
  const priv = !!opts.priv;
  const chat = priv || (duo && (opts.chat !== undefined ? opts.chat : true));
  const time = opts.time !== undefined ? opts.time : TIME; // 0 = sans limite
  const g = { casual, chat, priv, time, scene: opts.scene || SCENES[Math.floor(Math.random() * SCENES.length)], teams: [teamW, teamB], duo, turn: 0, teamMoves: [0, 0], clock: time > 0 ? [time, time] : [-1, -1], last: Date.now(), moves: [], claims: [null, null], done: false, claimTimer: null };
  for (const p of allOf(g)) p.game = g;
  games.add(g);
  for (const p of allOf(g)) {
    const s = sideOf(g, p);
    const opp = g.teams[1 - s];
    wsSend(p, {
      t: "start", mode: duo ? "duo" : (casual ? "online" : "ranked"), color: s === 0 ? "w" : "b", scene: g.scene,
      opp: { name: opp.map((x) => x.name).join(" + "), pts: (duo || casual) ? 0 : profile(opp[0]).pts, rank: (duo || casual) ? "" : tier(profile(opp[0]).pts) },
      mate: duo ? mateOf(g, p).name : "", chat, priv, ...info(p), clock: g.clock,
    });
  }
  if (duo) sendDuoTurn(g);
}

function matchRanked() {
  while (queue.length >= 2) {
    const a = queue.shift();
    let best = -1, bd = 1e9; const pa = profile(a).pts;
    for (let i = 0; i < queue.length; i++) {
      if (queue[i].uid === a.uid) continue;
      const d = Math.abs(profile(queue[i]).pts - pa); if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) { queue.unshift(a); return; }
    const b = queue.splice(best, 1)[0];
    if (Math.random() < 0.5) newGame([a], [b], false); else newGame([b], [a], false);
  }
}
function matchCasual() {
  while (cqueue.length >= 2) {
    const a = cqueue.shift(), b = cqueue.shift();
    if (Math.random() < 0.5) newGame([a], [b], false, true); else newGame([b], [a], false, true);
  }
}
function matchDuo() {
  while (duoQueue.length >= 2) {
    const p1 = duoQueue.shift(), p2 = duoQueue.shift();
    if (Math.random() < 0.5) newGame(p1.members.slice(), p2.members.slice(), true); else newGame(p2.members.slice(), p1.members.slice(), true);
  }
}

function soloWaiting() { for (const x of soloDuo) wsSend(x, { t: "waiting", n: soloDuo.length, need: 4 }); }
function matchSoloDuo() {
  while (soloDuo.length >= 4) {
    const four = soloDuo.splice(0, 4).sort(() => Math.random() - 0.5);
    newGame([four[0], four[1]], [four[2], four[3]], true, true, { chat: false });
  }
  soloWaiting();
}

function tick(g) {
  if (g.done || g.time <= 0) return;
  const now = Date.now();
  if (g.moves.length >= 2) g.clock[g.turn] -= (now - g.last) / 1000;
  g.last = now;
  if (g.clock[g.turn] <= 0) { g.clock[g.turn] = 0; finish(g, g.turn === 0 ? "0-1" : "1-0", "time"); }
}
setInterval(() => { for (const g of games) tick(g); }, 500);
// joueurs partis sans dire au revoir (wifi coupe...) : ping toutes les 15 s, deconnecte apres 45 s de silence
setInterval(() => {
  const now = Date.now();
  for (const c of clients) {
    if (now - (c.seen || now) > 45000) { try { c.sock.destroy(); } catch (e) {} continue; }
    try { c.sock.write(Buffer.from([0x89, 0])); } catch (e) {}
  }
}, 15000);

function leave(c) {
  const i = queue.indexOf(c); if (i >= 0) queue.splice(i, 1);
  const j = cqueue.indexOf(c); if (j >= 0) cqueue.splice(j, 1);
  const k = soloDuo.indexOf(c); if (k >= 0) { soloDuo.splice(k, 1); soloWaiting(); }
  leaveParty(c);
  const g = c.game;
  if (g && !g.done) {
    if (g.moves.length < 2) finish(g, null, "left");
    else finish(g, sideOf(g, c) === 0 ? "0-1" : "1-0", "left");
  }
}

function finish(g, result, reason) {
  if (g.done) return;
  g.done = true; clearTimeout(g.claimTimer); games.delete(g);
  const deltas = [0, 0];
  if (result && !g.duo && !g.casual) {
    const pw = profile(g.teams[0][0]), pb = profile(g.teams[1][0]);
    if (result === "1/2") { pw.d++; pb.d++; }
    else {
      const ff = reason !== "mate";
      const wi = result === "1-0" ? 0 : 1;
      deltas[wi] = ff ? PTS.ffWin : PTS.mateWin;
      deltas[1 - wi] = ff ? PTS.ffLoss : PTS.mateLoss;
      const pwin = wi === 0 ? pw : pb, plose = wi === 0 ? pb : pw;
      pwin.w++; plose.l++;
    }
    pw.games++; pb.games++;
    pw.pts = Math.max(0, pw.pts + deltas[0]); pb.pts = Math.max(0, pb.pts + deltas[1]);
    save(g.teams[0][0].uid); save(g.teams[1][0].uid);
  }
  for (const p of allOf(g)) {
    const s = sideOf(g, p);
    const msg = { t: "end", result: result || "1/2", reason, ranked: !!(result && !g.duo && !g.casual) };
    if (msg.ranked) { msg.delta = deltas[s]; msg.pts = profile(p).pts; msg.rank = tier(msg.pts); }
    wsSend(p, msg);
    p.game = null;
  }
  console.log(g.duo ? "duo" : (g.casual ? "partie" : "ranked"), allOf(g).map((x) => x.name).join(","), result || "annulee", reason, g.moves.length, "coups");
}

function sendTop(c) {
  const list = Object.entries(players).filter(([, p]) => p.games > 0).sort((a, b) => b[1].pts - a[1].pts || b[1].w - a[1].w);
  const top = list.slice(0, 100).map(([uid, p]) => ({ name: p.name, pts: p.pts, rank: tier(p.pts), games: p.games, avatar: p.avatar || 0, color: p.color === undefined ? 2 : p.color, country: p.country || "--", me: uid === c.uid }));
  const me = {};
  const i = list.findIndex(([uid]) => uid === c.uid);
  if (i >= 0) { me.pos = i + 1; me.pts = list[i][1].pts; me.rank = tier(me.pts); }
  wsSend(c, { t: "top", list: top, me });
}

loadAll().then(() => server.listen(PORT, HOST, () => console.log("ECHECS MONDE serveur sur le port " + PORT + " - laisse cette fenetre ouverte pendant que tu joues")))
  .catch((e) => { console.error("Impossible de charger les joueurs :", e.message); process.exit(1); });
