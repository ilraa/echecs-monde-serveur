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
// racine d'un mot : chevaux=cheval, chats=chat, mammiferes=mammifere=mammifer
function stem(w) {
  if (w.length <= 3) return w;
  if (/aux$/.test(w) && w.length > 4) w = w.slice(0, -3) + "al";
  else if (/eaux$/.test(w)) w = w.slice(0, -1);
  else w = w.replace(/[sx]$/, "");
  if (w.length > 4) w = w.replace(/e$/, "");
  return w;
}
function keyWords(s) { return words(s).filter((w) => !STOP.has(w) && !NEG_WORDS.has(w) && w.length > 1).map(stem); }
function isNegative(s) { const n = " " + norm(s) + " "; return / pas /.test(n) || / jamais /.test(n) || / aucun/.test(n) || / (ne|n) [a-z]+ (plus|rien) /.test(n); }
const QWORDS = /^(qui|quoi|que|quel|quelle|quels|quelles|comment|pourquoi|combien|ou|est ce|c est quoi|cest quoi|dis moi|tu sais|sais tu|connais tu|explique)\b/;
function isQuestion(s) { return /\?\s*$/.test(String(s).trim()) || QWORDS.test(norm(s)); }

// ---------------------------------------------------------------- comprendre une phrase : SUJET + VERBE + COMPLEMENT
// "Le chat est un mammifere" -> { s:[chat], v:"etre", o:[mammifere], isa:true }
// "Les mammiferes ont des poils" -> { s:[mammifere], v:"avoir", o:[poil] }
const VERBS = { est: "etre", sont: "etre", a: "avoir", ont: "avoir", peut: "pouvoir", peuvent: "pouvoir", mange: "manger", mangent: "manger", vit: "vivre", vivent: "vivre", fait: "faire", font: "faire", aime: "aimer", aiment: "aimer", boit: "boire", boivent: "boire", vole: "voler", volent: "voler", nage: "nager", nagent: "nager", pond: "pondre", pondent: "pondre" };
const ARTICLES = new Set(["un", "une", "des", "du", "de", "d"]);
function parse(text) {
  const ws = words(text);
  let i = ws.findIndex((w, k) => VERBS[w] && k > 0);
  if (i < 0) return null;
  const s = ws.slice(0, i).filter((w) => !STOP.has(w) && !NEG_WORDS.has(w) && w.length > 1).map(stem);
  const rest = ws.slice(i + 1).filter((w) => !NEG_WORDS.has(w));
  const isa = VERBS[ws[i]] === "etre" && ARTICLES.has(rest[0]);
  const o = rest.filter((w) => !STOP.has(w) && w.length > 1).map(stem);
  if (!s.length || !o.length) return null;
  return { s, v: VERBS[ws[i]], o, isa };
}
const same = (a, b) => a.length === b.length && a.every((w) => b.includes(w));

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

// deux phrases "concurrentes" : meme sujet + meme verbe, mais une autre reponse.
// (pas pour "est un" : le chat est un animal ET un mammifere, les deux sont vrais)
function rival(text, c) {
  const a = parse(text), b = c._p !== undefined ? c._p : (c._p = parse(c.text));
  if (!a || !b || a.isa || b.isa || a.v !== b.v || !same(a.s, b.s) || same(a.o, b.o)) return false;
  // les complements doivent etre courts et differents (Paris / Lyon, 4 / 6 pattes)
  return a.o.length <= 3 && b.o.length <= 3;
}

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
    } else if (!c.neg && !neg && rival(text, c)) {
      // meme sujet, meme verbe, autre reponse (Paris / Lyon) : version concurrente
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

// deduction : "X est un Y" + "les Y ont Z"  =>  "X a Z"
// renvoie les chaines de raisonnement trouvees (pour et contre)
function deduce(text, me) {
  const f = parse(text); if (!f) return { pour: [], contre: [] };
  const neg = isNegative(text);
  const facts = [];
  for (const c of brain.claims) { if (!alive(c)) continue; const pc = c._p !== undefined ? c._p : (c._p = parse(c.text)); if (pc) facts.push({ c, p: pc, n: c.by.filter((x) => x !== me).length }); }
  // categories de X (X est un Y), et categories des categories (2 etapes)
  const cats = [];
  for (const a of facts) if (a.p.isa && !a.c.neg && a.n && same(a.p.s, f.s)) cats.push({ y: a.p.o, chain: [a] });
  for (const c1 of cats.slice()) for (const a of facts) if (a.p.isa && !a.c.neg && a.n && same(a.p.s, c1.y) && !same(a.p.o, f.s)) cats.push({ y: a.p.o, chain: c1.chain.concat([a]) });
  const pour = [], contre = [];
  for (const cat of cats) {
    for (const b of facts) {
      if (!b.n || !same(b.p.s, cat.y) || b.p.v !== f.v || !same(b.p.o, f.o)) continue;
      const chain = cat.chain.concat([b]);
      (b.c.neg === neg ? pour : contre).push(chain);
    }
  }
  return { pour, contre };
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

// repondre a une question
function answer(q, me) {
  // question fermee ("est-ce que les chats ont des poils ?") : on raisonne sur la phrase
  const yesNo = norm(q).replace(/^(est ce que|est ce qu|est ce|tu crois que|c est vrai que|vrai que)\s*/, "");
  if (yesNo !== norm(q) && parse(yesNo)) return reason(yesNo, me || "", true);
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
  if (!scored.length) return { ok: true, kind: "question", know: false, steps: ["Je cherche tout ce qu'on m'a dit sur " + topics(q) + "…", "Je ne trouve rien du tout…"], text: "Je ne sais pas encore… Personne ne m'en a parlé. Apprends-le-moi en l'écrivant comme une phrase, par exemple : « La Lune tourne autour de la Terre »." };
  scored.sort((a, b) => b.cover - a.cover || b.votes - a.votes);
  const best = scored.filter((x) => x.cover >= scored[0].cover - 0.01).sort((a, b) => b.votes - a.votes);
  const top = best[0];
  const t = think(top.c.text, "");
  const steps = ["Je cherche tout ce qu'on m'a dit sur " + topics(q) + "…"];
  steps.push(nb(top.votes) + " " + (top.votes > 1 ? "m'ont dit" : "m'a dit") + " : « " + quote(top.c) + " ».");
  for (const alt of best.slice(1, 3)) steps.push("Mais " + nb(alt.votes) + " " + (alt.votes > 1 ? "m'ont" : "m'a") + " dit plutôt : « " + quote(alt.c) + " ».");
  if (t.against.length) { const n = t.against.reduce((x, a) => x + a.n, 0); steps.push(nb(n) + " " + (n > 1 ? "disent" : "dit") + " le contraire."); }
  if (best.length > 1) steps.push("La réponse la plus souvent donnée est la première, donc je choisis celle-là.");
  const total = best.reduce((s, x) => s + x.votes, 0);
  const prob = Math.round(100 * (top.votes + 1) / (total + 2));
  return { ok: true, kind: "question", know: true, verdict: prob >= 66 ? "vrai" : "doute", text: (prob >= 66 ? "D'après ce qu'on m'a appris : " : "Je crois que… ") + top.c.text, prob, steps, id: top.c.id };
}

// ---------------------------------------------------------------- message (le seul point d'entree du chat)
function topics(text) { return [...new Set(words(text).filter((w) => !STOP.has(w) && !NEG_WORDS.has(w) && !VERBS[w] && w.length > 1))].slice(0, 4).map((w) => "« " + w + " »").join(", "); }
function chainText(chain) { return chain.map((x) => "« " + quote(x.c) + " » (" + nb(x.n) + ")").join(", et "); }

function message(raw, ip) {
  const c = clean(raw, 220); if (!c.ok) return { ok: false, e: c.e };
  const me = personKey(ip);
  if (isQuestion(c.t)) return answer(c.t, me);
  if (keyWords(c.t).length < 2) return { ok: true, kind: "trop_court", steps: [], text: "Hmm, c'est un peu court… Dis-moi une vraie phrase, par exemple « Les chats ont quatre pattes »." };
  const r = reason(c.t, me);
  remember(c.t, me);
  return r;
}

// le coeur : reflechir a une phrase et dire ce qu'on en pense
function reason(text, me, asQuestion) {
  const steps = [];
  steps.push("Je cherche tout ce qu'on m'a dit sur " + topics(text) + "…");
  const t = think(text, me);
  const d = deduce(text, me);
  let P = t.P, C = t.C;
  if (t.P) steps.push(nb(t.P) + " " + (t.P > 1 ? "m'ont" : "m'a") + " déjà dit exactement ça.");
  for (const v of t.versions.slice(0, 2)) steps.push("Mais " + nb(v.n) + " " + (v.n > 1 ? "m'ont" : "m'a") + " dit autre chose : « " + quote(v) + " ».");
  for (const a of t.against.slice(0, 2)) steps.push(nb(a.n) + " " + (a.n > 1 ? "m'ont" : "m'a") + " dit le contraire : « " + quote(a) + " ».");
  if (!t.P && !t.C) steps.push("Personne ne m'en a parlé directement…");
  // deduction (compte moitie : c'est moins sur que si on me l'avait dit)
  let deduit = 0;
  for (const ch of d.pour.slice(0, 2)) {
    steps.push("Mais attends… on m'a dit " + chainText(ch) + ".");
    steps.push("Donc, logiquement, ça devrait être vrai !");
    deduit += 0.5 * Math.min(...ch.map((x) => x.n));
  }
  for (const ch of d.contre.slice(0, 2)) {
    steps.push("Hmm… on m'a aussi dit " + chainText(ch) + ".");
    steps.push("Ça voudrait dire que c'est plutôt faux…");
    C += 0.5 * Math.min(...ch.map((x) => x.n));
  }
  P += deduit;
  const prob = (P + 1) / (P + C + 2);
  let verdict, text2;
  if (P + C === 0) {
    verdict = "inconnu";
    text2 = asQuestion ? "Je ne sais pas encore… Personne ne m'en a parlé. Apprends-le-moi en l'écrivant comme une phrase !" : "Je ne sais pas encore si c'est vrai. Je le retiens, et je vérifierai avec ce que les autres me diront 🤔";
  } else if (prob >= 0.66 || (C === 0 && P > 0)) {
    verdict = "vrai";
    text2 = deduit && !t.P ? "Je pense que c'est vrai — personne ne me l'a dit, je l'ai déduit toute seule ! 💡" : (prob >= 0.75 ? "Oui, je pense que c'est vrai." : "Je pense que c'est vrai, mais on m'en a encore peu parlé.");
  } else if (prob <= 0.34 || (P === 0 && C > 0)) {
    verdict = "faux";
    text2 = t.versions.length ? "Non, je pense que c'est faux. Pour moi, c'est plutôt : « " + quote(t.versions[0]) + " »." : "Non, je pense que c'est faux.";
  } else {
    verdict = "doute";
    text2 = "Hmm… je ne suis pas sûre. Les gens ne sont pas d'accord entre eux, il me faudrait plus d'avis.";
  }
  if (P + C > 0) steps.push(P + C < 2 ? "C'est encore peu d'avis, donc je reste prudente." : "En tout, j'ai " + Math.round(P * 10) / 10 + " avis pour et " + Math.round(C * 10) / 10 + " contre.");
  const ask = curious(text, me, t, verdict);
  return { ok: true, kind: asQuestion ? "question" : "affirmation", verdict, prob: Math.round(prob * 100), text: text2, steps, ask };
}

// ---------------------------------------------------------------- curiosite : elle pose des questions
const PAIRS = [["est", "sont"], ["a", "ont"], ["peut", "peuvent"], ["mange", "mangent"], ["vit", "vivent"], ["fait", "font"], ["aime", "aiment"], ["boit", "boivent"], ["vole", "volent"], ["nage", "nagent"], ["pond", "pondent"]];
function conj(v, plural) { const n = norm(v); const p = PAIRS.find((x) => x.includes(n)); return p ? p[plural ? 1 : 0] : v; }
function split(text) {
  const raw = String(text).trim().replace(/[.!?…]+$/, "").split(/\s+/);
  const i = raw.findIndex((w, k) => k > 0 && VERBS[norm(w)]);
  if (i < 0 || i === raw.length - 1) return null;
  return { subj: raw.slice(0, i).join(" "), verb: raw[i], obj: raw.slice(i + 1).join(" ") };
}
const PL = ["les", "des", "ces", "mes", "tes", "ses", "nos", "vos", "leurs"];
function plural(subj) { const w = words(subj); return PL.includes(w[0]) || (w.length > 1 && /[sx]$/.test(w[w.length - 1])); }
const ART = /^(le|la|les|l'|un|une|des|du|ce|cet|cette|ces|mon|ma|mes|ton|ta|tes|son|sa|ses)\b/i;
function low(subj) { return ART.test(subj) ? subj[0].toLowerCase() + subj.slice(1) : subj; }
function cap(t) { return t[0].toUpperCase() + t.slice(1); }
const VOW = /^[aeiouyhàâéèêîïôû]/i;
function negate(subj, verb, obj) {
  const o = obj.replace(/^(des|du|de la|de l'|un|une)\s*/i, "").trim();
  const art = /^(des|du|de la|de l'|un|une)\b/i.test(obj) ? (VOW.test(o) ? "d'" : "de ") : "";
  return cap(subj) + " " + (VOW.test(verb) ? "n'" : "ne ") + verb + " pas " + art + (art ? o : obj);
}
function yesNo(subj, verb, obj, before, after) {
  const pl = plural(subj), v = conj(verb, pl);
  const claim = cap(subj) + " " + v + " " + obj;
  const l = low(subj) + " " + v + " " + obj;
  return { q: before + l + after, oui: claim, non: negate(subj, v, obj) };
}
function curious(text, me, t, verdict) {
  if (verdict === "doute" && t.versions.length) return { q: "Alors, qui a raison ? « " + text + " » ou « " + quote(t.versions[0]) + " » ? Explique-moi !" };
  const f = parse(text), sp = split(text);
  if (!f || !sp || isNegative(text)) return verdict === "inconnu" ? { q: "C'est nouveau pour moi ! Tu peux m'en dire plus ?" } : null;
  const facts = [];
  for (const c of brain.claims) { if (!alive(c)) continue; const pc = c._p !== undefined ? c._p : (c._p = parse(c.text)); if (pc) facts.push({ c, p: pc }); }
  const known = (sArr, v, o) => facts.some((x) => same(x.p.s, sArr) && x.p.v === v && same(x.p.o, o));
  const subjOf = (x) => { const q = split(x.c.text); return q && q.subj; };
  const ok = (x) => !x.c.neg && x.c.by.some((p) => p !== me) || (!x.c.neg && x.c.by.includes(me));
  if (f.isa) {
    // "le chien est un mammifere" + "les mammiferes ont des poils" -> "donc le chien a des poils ?"
    for (const y of facts) {
      if (!ok(y) || y.p.isa || !same(y.p.s, f.o) || known(f.s, y.p.v, y.p.o)) continue;
      const yp = split(y.c.text); if (!yp) continue;
      return yesNo(sp.subj, yp.verb, yp.obj, "Donc ", ", c'est ça ? 🤔");
    }
    if (!facts.some((y) => same(y.p.s, f.o))) return { q: "Je ne connais pas bien ça… C'est quoi, " + sp.obj.replace(/^(un|une|des)\s+/i, (m) => m.toLowerCase()) + " ? Qu'est-ce que ça a, qu'est-ce que ça fait ?" };
    return null;
  }
  // freres : "le chat est un mammifere", "le chien est un mammifere" + "les chats ont des poils" -> "et le chien ?"
  const cats = facts.filter((a) => ok(a) && a.p.isa && same(a.p.s, f.s)).map((a) => a.p.o);
  for (const y of cats) for (const w of facts) {
    if (!ok(w) || !w.p.isa || !same(w.p.o, y) || same(w.p.s, f.s) || known(w.p.s, f.v, f.o)) continue;
    const ws = subjOf(w); if (!ws) continue;
    if (deduce(cap(ws) + " " + conj(sp.verb, plural(ws)) + " " + sp.obj, "").pour.length) continue; // elle le sait deja par deduction
    const r = yesNo(ws, sp.verb, sp.obj, "", "");
    r.q = "Et " + low(ws) + " ? Est-ce qu'" + (plural(ws) ? "ils " : "il ") + conj(sp.verb, plural(ws)) + " " + sp.obj + " aussi ?";
    return r;
  }
  // membres : "les mammiferes ont des poils" + "le chat est un mammifere" -> "donc le chat a des poils ?"
  for (const w of facts) {
    if (!ok(w) || !w.p.isa || !same(w.p.o, f.s) || known(w.p.s, f.v, f.o)) continue;
    const ws = subjOf(w); if (!ws) continue;
    return yesNo(ws, sp.verb, sp.obj, "Ah ! Donc ", " aussi, c'est ça ? 🤔");
  }
  if (!cats.length && f.s.length === 1) return { q: "Mais au fait… c'est quoi, " + low(sp.subj) + " ? Un animal, un objet, un endroit… ?" };
  return verdict === "inconnu" ? { q: "C'est nouveau pour moi ! Tu peux m'en dire plus ?" } : null;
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
function exportBrain() { return { ...brain, claims: brain.claims.map(({ _k, _p, ...c }) => c) }; }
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
