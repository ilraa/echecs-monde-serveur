// BEBE IA — une IA qui ne sait rien du monde : tout le monde lui apprend des choses.
// Quand on lui dit quelque chose, elle reflechit : est-ce vrai ou faux ?
// Pour ca, elle regarde ce que les AUTRES personnes ont dit sur le meme sujet :
//   - les memes phrases (dites par d'autres personnes)      -> ca la rend plus sure que c'est vrai
//   - les phrases qui disent le contraire ("ne ... pas")     -> ca la fait douter
//   - les phrases presque pareilles avec un autre mot        -> versions concurrentes (Paris / Lyon)
// Chaque personne ne compte qu'une fois par phrase (on ne peut pas tricher en repetant).
// Aucune dependance. Utilise par server.js.
"use strict";
const crypto = require("crypto");

// ---------------------------------------------------------------- texte
const STOP = new Set("le la les un une des du de d l a au aux et ou est c ce cet cette ces qui que quoi qu en dans sur pour par avec sans je tu il elle on nous vous ils elles me te se mon ma mes ton ta tes son sa ses y plus tres bien alors donc mais comme quel quelle quels quelles comment pourquoi combien quand ca cela sont etait sait savais savez dit dire vrai faux oui non ont".split(" "));
const NEG_WORDS = new Set(["ne", "n", "pas", "jamais", "aucun", "aucune", "rien", "nul"]);
function norm(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9' -]/g, " ").replace(/['-]/g, " ").replace(/\s+/g, " ").trim();
}
function words(s) { return norm(s).split(" ").filter(Boolean); }
function stem(w) { return w.length > 3 ? w.replace(/(es|s|x)$/, "") : w; }
function keyWords(s) { return words(s).filter((w) => !STOP.has(w) && !NEG_WORDS.has(w) && w.length > 1).map(stem); }
function isNegative(s) { const n = " " + norm(s) + " "; return / pas /.test(n) || / jamais /.test(n) || / aucun/.test(n) || / (ne|n) [a-z]+ (plus|rien) /.test(n); }
const QWORDS = /^(qui|quoi|que|quel|quelle|quels|quelles|comment|pourquoi|combien|ou|est ce|c est quoi|cest quoi|dis moi|tu sais|sais tu|connais tu|explique)\b/;
function isQuestion(s) { return /\?\s*$/.test(String(s).trim()) || QWORDS.test(norm(s)); }

// ---------------------------------------------------------------- protection
const BAD = /(fuck|shit|bitch|pute|putain|salope|connard|conasse|encul|nique|ntm|\bpd\b|fdp|\btg\b|batard|nazi|hitler|negro|nigg|bougnoul|youpin|sexe|porno|\bcul\b|\bbite|couille|chatte|suicide|\btuer\b|drogue|cocaine)/i;
const LINK = /(https?:|www\.|\.com\b|\.fr\b|\.net\b|\.org\b|discord\.gg|@)/i;
const PHONE = /(\d[\s.-]?){8,}/;
function clean(text, max) {
  const t = String(text || "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  if (!t) return { ok: false, e: "vide" };
  if (BAD.test(norm(t)) || BAD.test(t)) return { ok: false, e: "gros_mot" };
  if (LINK.test(t)) return { ok: false, e: "lien" };
  if (PHONE.test(t)) return { ok: false, e: "numero" };
  return { ok: true, t };
}

// ---------------------------------------------------------------- memoire
// claim = { id, text, neg, by: [empreintes des personnes qui l'ont dit], t, hidden }
function emptyBrain() { return { v: 2, claims: [], next: 1, people: [], born: Date.now() }; }
let brain = emptyBrain();
function kw(c) { return c._k || (c._k = keyWords(c.text)); }
function sim(a, b) {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a), sb = new Set(b); let both = 0; for (const w of sa) if (sb.has(w)) both++;
  return (2 * both) / (sa.size + sb.size);
}
function diffWords(a, b) { const sb = new Set(b), sa = new Set(a); return [[...sa].filter((w) => !sb.has(w)), [...sb].filter((w) => !sa.has(w))]; }
function alive(c) { return !c.hidden; }

// reflechir : que disent les autres sur ce sujet ?
function think(text, me) {
  const k = keyWords(text), neg = isNegative(text);
  const pour = new Set(), contre = new Set();
  const same = [], against = [], versions = [];
  for (const c of brain.claims) {
    if (!alive(c)) continue;
    const ck = kw(c), s = sim(k, ck);
    if (s < 0.5) continue;
    const others = c.by.filter((p) => p !== me);
    if (!others.length) continue;
    const [mine, theirs] = diffWords(k, ck);
    if (mine.length === 0 && theirs.length === 0) {
      // meme phrase : d'accord si meme sens, contre si l'une dit "pas"
      if (c.neg === neg) { others.forEach((p) => pour.add(p)); same.push(c); }
      else { others.forEach((p) => contre.add(p)); against.push(c); }
    } else if (mine.length <= 2 && theirs.length <= 2 && mine.length >= 1 && theirs.length >= 1 && !c.neg && !neg) {
      // presque la meme phrase avec un autre mot (Paris / Lyon) : version concurrente
      others.forEach((p) => contre.add(p)); versions.push(c);
    }
  }
  for (const p of pour) contre.delete(p); // quelqu'un qui dit les deux ne compte pas contre
  // regroupe les phrases qui disent la meme chose avec d'autres mots
  const group = (list) => {
    const m = new Map();
    for (const c of list) { const key = [...new Set(kw(c))].sort().join(" ") + (c.neg ? "!" : ""); const g = m.get(key) || { c, by: new Set() }; c.by.forEach((p) => p !== me && g.by.add(p)); m.set(key, g); }
    return [...m.values()].sort((x, y) => y.by.size - x.by.size).map((g) => ({ text: g.c.text, n: g.by.size }));
  };
  const P = pour.size, C = contre.size;
  return { P, C, prob: (P + 1) / (P + C + 2), same, against: group(against), versions: group(versions) };
}

function remember(text, me) {
  const n = norm(text), neg = isNegative(text);
  let c = brain.claims.find((x) => norm(x.text) === n);
  if (c) { if (!c.by.includes(me)) c.by.push(me); if (c.by.length > 500) c.by.shift(); }
  else { c = { id: brain.next++, text, neg, by: [me], t: Date.now() }; brain.claims.push(c); }
  if (!brain.people.includes(me)) { brain.people.push(me); if (brain.people.length > 50000) brain.people.shift(); }
  if (brain.claims.length > 20000) brain.claims.splice(0, 1000);
  save();
  return c;
}

function quote(c) { return c.text.length > 90 ? c.text.slice(0, 87) + "…" : c.text; }
function nb(n) { return n + (n > 1 ? " personnes" : " personne"); }
// combien de personnes differentes ont dit une phrase "pareille" (memes mots importants, meme sens)
function supporters(c) {
  const k = kw(c), set = new Set();
  for (const x of brain.claims) { if (!alive(x) || x.neg !== c.neg) continue; const [a, b] = diffWords(k, kw(x)); if (!a.length && !b.length) x.by.forEach((p) => set.add(p)); }
  return set.size;
}

// repondre a une question avec ce que la majorite a dit
function answer(q) {
  const k = keyWords(q);
  const seen = new Set(), scored = [];
  for (const c of brain.claims) {
    if (!alive(c) || c.neg) continue;
    const ck = kw(c), sb = new Set(ck);
    let both = 0; for (const w of new Set(k)) if (sb.has(w)) both++;
    const cover = both / Math.max(1, new Set(k).size);
    const key = [...new Set(ck)].sort().join(" ");
    if (cover >= 0.5 && !seen.has(key)) { seen.add(key); scored.push({ c, cover, votes: supporters(c) }); }
  }
  if (!scored.length) return { ok: true, kind: "question", know: false, text: "Je ne sais pas encore… Personne ne m'en a parlé. Apprends-le-moi en l'écrivant comme une phrase, par exemple : « La Lune tourne autour de la Terre »." };
  scored.sort((a, b) => b.cover - a.cover || b.votes - a.votes);
  const best = scored.filter((x) => x.cover >= scored[0].cover - 0.01).sort((a, b) => b.votes - a.votes);
  const top = best[0];
  const t = think(top.c.text, "");
  const lines = [nb(top.votes) + " " + (top.votes > 1 ? "m'ont dit" : "m'a dit") + " ça."];
  for (const alt of best.slice(1, 3)) lines.push(nb(alt.votes) + " " + (alt.votes > 1 ? "disent" : "dit") + " plutôt : « " + quote(alt.c) + " »");
  if (t.against.length) { const n = t.against.reduce((x, a) => x + a.n, 0); lines.push(nb(n) + " " + (n > 1 ? "disent" : "dit") + " le contraire."); }
  const total = best.reduce((s, x) => s + x.votes, 0);
  return { ok: true, kind: "question", know: true, text: top.c.text, prob: Math.round(100 * (top.votes + 1) / (total + 2)), lines, id: top.c.id };
}

// ---------------------------------------------------------------- message (le seul point d'entree du chat)
function message(raw, ip) {
  const c = clean(raw, 220); if (!c.ok) return { ok: false, e: c.e };
  const me = personKey(ip);
  if (isQuestion(c.t)) return answer(c.t);
  if (keyWords(c.t).length < 2) return { ok: true, kind: "trop_court", text: "Hmm, c'est un peu court… Dis-moi une vraie phrase, par exemple « Les chats ont quatre pattes »." };
  const t = think(c.t, me);
  const claim = remember(c.t, me);
  const lines = [];
  if (t.P) lines.push(nb(t.P) + " " + (t.P > 1 ? "m'ont" : "m'a") + " déjà dit la même chose.");
  for (const v of t.versions.slice(0, 2)) lines.push(nb(v.n) + " " + (v.n > 1 ? "disent" : "dit") + " plutôt : « " + quote(v) + " »");
  for (const a of t.against.slice(0, 2)) lines.push(nb(a.n) + " " + (a.n > 1 ? "disent" : "dit") + " le contraire : « " + quote(a) + " »");
  let verdict, text;
  if (t.P + t.C === 0) { verdict = "inconnu"; text = "Je ne savais pas ça ! Personne ne m'en a encore parlé. Je le retiens, et je verrai si d'autres personnes disent pareil."; }
  else if (t.prob >= 0.66) { verdict = "vrai"; text = "Je pense que c'est VRAI."; }
  else if (t.prob <= 0.34) { verdict = "faux"; text = "Je pense que c'est FAUX."; }
  else { verdict = "doute"; text = "Je ne suis pas sûre… les gens ne sont pas d'accord entre eux."; }
  return { ok: true, kind: "affirmation", verdict, prob: Math.round(t.prob * 100), text, lines, id: claim.id };
}

function stats() { return { ok: true, claims: brain.claims.filter(alive).length, people: brain.people.length, born: brain.born }; }

// ---------------------------------------------------------------- moderation (cle secrete IA_ADMIN_KEY sur Render)
function adminList() { return brain.claims.slice().sort((a, b) => b.t - a.t).slice(0, 400).map((c) => ({ id: c.id, text: c.text, n: c.by.length, hidden: !!c.hidden })); }
function adminHide(id, hide) { const c = brain.claims.find((x) => x.id === (id | 0)); if (!c) return { ok: false }; c.hidden = !!hide; save(); return { ok: true }; }

// ---------------------------------------------------------------- sauvegarde
let saver = null;
function setSaver(fn) { saver = fn; }
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => { if (saver) saver(exportBrain()); }, 1500); }
function exportBrain() { return { ...brain, claims: brain.claims.map(({ _k, ...c }) => c) }; }
function load(data) { brain = data && data.v === 2 ? { ...emptyBrain(), ...data } : emptyBrain(); }

// ---------------------------------------------------------------- limites par IP
const hits = new Map();
function limited(ip, kind, max) {
  const k = ip + "|" + kind, now = Date.now();
  const arr = (hits.get(k) || []).filter((t) => now - t < 3600000);
  if (arr.length >= max) { hits.set(k, arr); return true; }
  arr.push(now); hits.set(k, arr); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, arr] of hits) if (!arr.some((t) => now - t < 3600000)) hits.delete(k); }, 600000).unref();
// une "personne" = une empreinte de son adresse (on ne garde jamais l'adresse elle-meme)
function personKey(ip) { return crypto.createHash("sha256").update("bebeia|" + ip).digest("hex").slice(0, 12); }

module.exports = { message, stats, adminList, adminHide, load, setSaver, limited, _brain: () => brain };
