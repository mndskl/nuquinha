"use strict";
/* Nuquinha — versão standalone para GitHub Pages.
   Multiplayer P2P via PeerJS/WebRTC; progresso sincronizado na nuvem (Firebase
   Firestore + PIN de 4 dígitos) com espelho local em localStorage. */
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
// Aparelho touch de verdade = ponteiro primário "coarse" (celular/tablet).
// NÃO usar "ontouchstart": notebook com tela touch tem mouse como ponteiro
// primário e deve usar os controles de computador. Além disso, cada evento
// decide pelo pointerType (mouse = puxar o taco; touch = mirar/barra).
const IS_TOUCH = !!(window.matchMedia && matchMedia("(pointer: coarse)").matches);

/* ---------------- Perfis, ranking, tacos ---------------- */
const PLAYERS = ["Amanda", "Giovanna"];
const RANKS = [
  { wins: 35, name: "Diamante", color: "#b9f2ff" },
  { wins: 30, name: "Ametista", color: "#b388ff" },
  { wins: 26, name: "Safira", color: "#2979ff" },
  { wins: 20, name: "Platina", color: "#cfd8dc" },
  { wins: 13, name: "Ouro", color: "#ffd600" },
  { wins: 7,  name: "Prata", color: "#b0bec5" },
  { wins: 3,  name: "Bronze", color: "#cd7f32" },
];
function rankOf(wins) {
  for (const r of RANKS) if (wins >= r.wins) return r;
  return { wins: 0, name: "Sem ranking", color: "#e7b8d4" };
}
const CUES = [
  { id: "macaxeira",    name: "Macaxeira",    price: 0,    stats: [30, 32, 28, 34], colors: ["#8d5a3b", "#f3e2c7", "#e8a2b8"] },
  { id: "patinho",      name: "Patinho",      price: 150,  stats: [38, 40, 36, 42], colors: ["#fdd835", "#fb8c00", "#fff9c4"] },
  { id: "pica-pau",     name: "Pica-Pau",     price: 225,  stats: [45, 47, 43, 49], colors: ["#1e5aa8", "#e53935", "#ffffff"] },
  { id: "girassol",     name: "Girassol",     price: 375,  stats: [52, 54, 51, 56], colors: ["#ffb300", "#6d4c41", "#ffecb3"] },
  { id: "beijo",        name: "Beijo",        price: 525,  stats: [59, 61, 58, 63], colors: ["#ec407a", "#c2185b", "#ffd9ec"] },
  { id: "caca-palavras",name: "Caça-Palavras",price: 675,  stats: [66, 68, 65, 70], colors: ["#fdf6e3", "#3b1032", "#f8bbd0"] },
  { id: "aborgue",      name: "Aborgue",      price: 900,  stats: [73, 75, 72, 77], colors: ["#e8a34c", "#7ac74f", "#c0392b"] },
  { id: "swift",        name: "Swift",        price: 1125, stats: [80, 83, 79, 84], colors: ["#f8bbd0", "#b388ff", "#ffffff"] },
  { id: "universo",     name: "Universo",     price: 1425, stats: [88, 90, 87, 91], colors: ["#101736", "#7e57c2", "#f48fb1"] },
  { id: "titinho",      name: "Titinho",      price: 1800, stats: [96, 97, 95, 98], colors: ["#e8d5b5", "#3e2723", "#fff6e8"] },
];
const cueById = (id) => CUES.find((c) => c.id === id) || CUES[0];

const LS_KEY = "nuquinha-github-v1";
let store = { last: null, profiles: {} };
try {
  const raw = localStorage.getItem(LS_KEY);
  if (raw) store = JSON.parse(raw);
} catch (e) { /* localStorage indisponível */ }
for (const name of PLAYERS) {
  if (!store.profiles[name]) store.profiles[name] = { coins: 0, owned: ["macaxeira"], cue: "macaxeira", wins: 0, losses: 0, atualizadoEm: 0 };
  if (!store.profiles[name].atualizadoEm) store.profiles[name].atualizadoEm = 0;
}
function saveStore() { try { localStorage.setItem(LS_KEY, JSON.stringify(store)); } catch (e) {} }
let me = PLAYERS.includes(store.last) ? store.last : null;
const myProfile = () => store.profiles[me];

/* ---------------- Nuvem: Firebase Firestore + PIN ----------------
   Documento perfis/amanda e perfis/giovanna, campos exatos das regras:
   pinHash, salt, moedas, tacos, tacoEquipado, vitorias, derrotas, atualizadoEm.
   Sem internet / sem regras coladas, o jogo continua só com o progresso local. */
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCq6l9TeTFZ84ra-iNVJcLmR6l0HULD6QM",
  authDomain: "nuquinha-84c50.firebaseapp.com",
  projectId: "nuquinha-84c50",
  storageBucket: "nuquinha-84c50.firebasestorage.app",
  messagingSenderId: "651313448727",
  appId: "1:651313448727:web:a30907799ec416d24f9952",
};
const SESSION_KEY = "nuquinha-session-v1";
let unlocked = false;       // PIN conferido (ou modo local liberado)
let localOnly = false;      // nuvem indisponível: joga com progresso do aparelho
let cloudAuth = null;       // { pinHash, salt } do perfil desbloqueado
let syncMsg = "";
let syncTimer = null;
let pinState = null;        // { name, mode: "enter"|"create"|"confirm", doc, firstPin }
let fbPromise = null;

function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch (e) { return null; }
}
function saveSession(name, pinHash, salt) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify({ name, pinHash, salt })); } catch (e) {}
}
function clearSession() { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} }

async function hashPin(salt, pin) {
  const data = new TextEncoder().encode(salt + ":" + pin);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function randomSalt() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a).map((b) => b.toString(16).padStart(2, "0")).join("");
}
/* Merge determinístico local x nuvem (jogo offline não se perde):
   tacos = união; vitórias/derrotas = maior valor; moedas e taco equipado
   vêm do lado com atualizadoEm mais recente (empate: nuvem). */
function mergeProgress(local, cloud) {
  const owned = Array.from(new Set(["macaxeira", ...(local.owned || []), ...(cloud.tacos || [])]))
    .filter((id) => CUES.some((c) => c.id === id)).slice(0, 10);
  const localNewer = (local.atualizadoEm || 0) > (cloud.atualizadoEm || 0);
  let cue = localNewer ? local.cue : cloud.tacoEquipado;
  if (!owned.includes(cue)) cue = owned.includes(local.cue) ? local.cue : "macaxeira";
  return {
    coins: clamp(Math.round(localNewer ? local.coins : cloud.moedas) || 0, 0, 100000),
    owned, cue,
    wins: Math.max(local.wins || 0, cloud.vitorias || 0),
    losses: Math.max(local.losses || 0, cloud.derrotas || 0),
    atualizadoEm: Math.max(local.atualizadoEm || 0, cloud.atualizadoEm || 0),
  };
}
function cloudDocFromProfile() {
  const p = myProfile();
  return {
    pinHash: cloudAuth.pinHash, salt: cloudAuth.salt,
    moedas: clamp(Math.round(p.coins) || 0, 0, 100000),
    tacos: p.owned.slice(0, 10), tacoEquipado: p.cue,
    vitorias: p.wins | 0, derrotas: p.losses | 0,
    atualizadoEm: p.atualizadoEm || Date.now(),
  };
}
function loadFirebase() {
  if (!fbPromise) {
    fbPromise = (async () => {
      const appMod = await import("https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js");
      const fs = await import("https://www.gstatic.com/firebasejs/11.1.0/firebase-firestore.js");
      const app = appMod.initializeApp(FIREBASE_CONFIG);
      return { db: fs.getFirestore(app), fs };
    })().catch((e) => { fbPromise = null; throw e; });
  }
  return fbPromise;
}
async function fetchCloudProfile(name) {
  const { db, fs } = await loadFirebase();
  const snap = await fs.getDoc(fs.doc(db, "perfis", name.toLowerCase()));
  return snap.exists() ? snap.data() : null;
}
async function pushCloudNow() {
  if (!cloudAuth || localOnly || !me) return;
  const { db, fs } = await loadFirebase();
  await fs.setDoc(fs.doc(db, "perfis", me.toLowerCase()), cloudDocFromProfile());
}
function setSyncMsg(msg) { syncMsg = msg; const el = $("sync-status"); if (el) el.textContent = msg; }
function cloudErrorMsg(e) {
  return e && e.code === "permission-denied"
    ? "A sincronização na nuvem ainda não está ativa — jogando com o progresso deste aparelho 💕"
    : "Sem conexão com a nuvem agora — progresso salvo neste aparelho, sincroniza depois 💕";
}
function scheduleCloudSync() {
  if (!cloudAuth || localOnly) return;
  setSyncMsg("Salvando na nuvem… ☁️");
  clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    try { await pushCloudNow(); setSyncMsg("Progresso salvo na nuvem ☁️"); }
    catch (e) { setSyncMsg(cloudErrorMsg(e)); }
  }, 800);
}
/* Toda mudança de progresso passa por aqui: salva local na hora e sincroniza. */
function progressChanged() {
  myProfile().atualizadoEm = Date.now();
  saveStore();
  scheduleCloudSync();
}
function finishUnlock(name, msg) {
  unlocked = true;
  setSyncMsg(msg);
  renderMenu();
  showScreen("menu");
}
function localOnlyUnlock(e) {
  localOnly = true; cloudAuth = null;
  finishUnlock(me, cloudErrorMsg(e));
}
async function applyCloudAndUnlock(name, cloudData, pinHash, salt) {
  cloudAuth = { pinHash, salt };
  localOnly = false;
  const merged = mergeProgress(store.profiles[name], cloudData);
  store.profiles[name] = merged;
  saveStore();
  saveSession(name, pinHash, salt);
  finishUnlock(name, "Progresso salvo na nuvem ☁️");
  // Se o merge trouxe algo do aparelho, sobe o resultado pra nuvem.
  const docNow = cloudDocFromProfile();
  if (JSON.stringify(docNow) !== JSON.stringify({ ...cloudData })) {
    try { await pushCloudNow(); } catch (e) { setSyncMsg(cloudErrorMsg(e)); }
  }
}
async function beginUnlock(name) {
  unlocked = false; localOnly = false; cloudAuth = null;
  setSyncMsg("Conferindo seu progresso na nuvem… ☁️");
  renderMenu();
  let cloudData;
  try {
    cloudData = await fetchCloudProfile(name);
  } catch (e) {
    if (me === name) localOnlyUnlock(e);
    return;
  }
  if (me !== name) return;
  const session = loadSession();
  if (cloudData && session && session.name === name && session.pinHash === cloudData.pinHash) {
    await applyCloudAndUnlock(name, cloudData, cloudData.pinHash, cloudData.salt);
    return;
  }
  if (session && session.name === name) clearSession();
  showPin(name, cloudData ? "enter" : "create", cloudData);
}
function showPin(name, mode, cloudData) {
  pinState = { name, mode, doc: cloudData, firstPin: null };
  $("pin-title").textContent = "Oi, " + name + "! 🔐";
  $("pin-text").textContent = mode === "create"
    ? "Crie um PIN de 4 dígitos pra proteger seu progresso na nuvem. Você vai usar ele pra entrar em qualquer celular."
    : "Digite seu PIN de 4 dígitos pra carregar seu progresso da nuvem.";
  $("pin-msg").textContent = "";
  setPinValue("");
  showScreen("pin");
  setTimeout(() => $("pin-input").focus(), 60);
}
function setPinValue(v) {
  $("pin-input").value = v;
  const dots = $("pin-dots").children;
  for (let i = 0; i < 4; i++) dots[i].classList.toggle("on", i < v.length);
}
async function submitPin() {
  if (!pinState) return;
  const pin = $("pin-input").value;
  if (!/^\d{4}$/.test(pin)) { $("pin-msg").textContent = "O PIN tem 4 dígitos, tá? 💕"; return; }
  const { name, mode, doc } = pinState;
  if (mode === "create") {
    pinState = { name, mode: "confirm", doc, firstPin: pin };
    $("pin-text").textContent = "Digite o PIN de novo pra confirmar 💕";
    $("pin-msg").textContent = "";
    setPinValue("");
    return;
  }
  if (mode === "confirm") {
    if (pin !== pinState.firstPin) {
      pinState = { name, mode: "create", doc, firstPin: null };
      $("pin-text").textContent = "Os PINs não bateram. Crie um PIN de 4 dígitos pra proteger seu progresso na nuvem.";
      $("pin-msg").textContent = "Tenta de novo, moza 💕";
      setPinValue("");
      return;
    }
    $("pin-msg").textContent = "Criando seu perfil na nuvem… ☁️";
    try {
      const salt = randomSalt();
      const pinHash = await hashPin(salt, pin);
      cloudAuth = { pinHash, salt };
      localOnly = false;
      store.profiles[name].atualizadoEm = Date.now();
      saveStore();
      await pushCloudNow(); // semeia a nuvem com o progresso que já existe no aparelho
      saveSession(name, pinHash, salt);
      pinState = null;
      finishUnlock(name, "Progresso salvo na nuvem ☁️");
    } catch (e) {
      pinState = null;
      localOnlyUnlock(e);
    }
    return;
  }
  // mode === "enter"
  $("pin-msg").textContent = "Conferindo… ☁️";
  try {
    const pinHash = await hashPin(doc.salt, pin);
    if (pinHash !== doc.pinHash) {
      $("pin-msg").textContent = "PIN incorreto, moza. Tenta de novo 💕";
      setPinValue("");
      return;
    }
    pinState = null;
    await applyCloudAndUnlock(name, doc, doc.pinHash, doc.salt);
  } catch (e) {
    $("pin-msg").textContent = "Não consegui conferir agora. Confira a internet e tente de novo 💕";
    setPinValue("");
  }
}


/* ---------------- Áudio sintetizado ---------------- */
const AudioFX = {
  ctx: null, muted: false,
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === "suspended") this.ctx.resume();
    return this.ctx;
  },
  env(gain, t, peak, dur) {
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  },
  noiseBuffer(dur) {
    const ctx = this.ctx, buf = ctx.createBuffer(1, Math.max(1, ctx.sampleRate * dur), ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  },
  thock(freq, peak, dur, type) {
    if (this.muted || !this.ensure()) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = type || "sine";
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.55, t + dur);
    this.env(g, t, peak, dur);
    osc.connect(g).connect(ctx.destination);
    osc.start(t); osc.stop(t + dur + 0.02);
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuffer(dur);
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = freq * 2.2; bp.Q.value = 1.1;
    const ng = ctx.createGain(); this.env(ng, t, peak * 0.55, dur * 0.7);
    src.connect(bp).connect(ng).connect(ctx.destination);
    src.start(t);
  },
  cueHit(power) { this.thock(210 + power * 130, 0.12 + power * 0.3, 0.09, "triangle"); },
  ballHit(strength) {
    const s = clamp(strength, 0, 1);
    if (s < 0.03) return;
    this.thock(900 + s * 700, 0.05 + s * 0.34, 0.055 + s * 0.03, "sine");
  },
  cushion(strength) {
    const s = clamp(strength, 0, 1);
    if (s < 0.05) return;
    this.thock(150, 0.04 + s * 0.16, 0.1, "triangle");
  },
  pocket(speed) {
    if (this.muted || !this.ensure()) return;
    const ctx = this.ctx, t = ctx.currentTime, s = clamp(speed / 900, 0.15, 1);
    this.thock(320 + s * 160, 0.16 + s * 0.22, 0.08, "triangle");           // toc seco na boca da caçapa
    const drop = ctx.createBufferSource(); drop.buffer = this.noiseBuffer(0.35);
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 700;
    const dg = ctx.createGain();
    dg.gain.setValueAtTime(0.0001, t + 0.05);
    dg.gain.exponentialRampToValueAtTime(0.1 + s * 0.12, t + 0.1);
    dg.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    drop.connect(lp).connect(dg).connect(ctx.destination); drop.start(t + 0.05); // queda abafada + rede
    const settleAt = t + 0.24 + Math.random() * 0.08;
    const osc = ctx.createOscillator(), g = ctx.createGain();               // bola assentando nas outras
    osc.type = "sine"; osc.frequency.setValueAtTime(240, settleAt);
    osc.frequency.exponentialRampToValueAtTime(150, settleAt + 0.09);
    this.env(g, settleAt, 0.07 + s * 0.06, 0.1);
    osc.connect(g).connect(ctx.destination); osc.start(settleAt); osc.stop(settleAt + 0.12);
  },
};

/* ---------------- Palco horizontal sempre ---------------- */
const stage = $("stage");
let stageRotated = false, stageScale = 1;
let stageCenter = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
let lastFit = null; // {w, h, rotated} do último ajuste aplicado
function fitStage() {
  const vv = window.visualViewport;
  const w = vv ? vv.width : window.innerWidth;
  let h = vv ? vv.height : window.innerHeight;
  const rotated = h > w;
  // Barra do navegador aparecendo/sumindo muda só a altura: mantém a menor
  // altura já vista pra mesma largura/orientação, pro palco não pular nem
  // deslizar. Mudou a largura ou girou o aparelho, reajusta de verdade.
  if (lastFit && rotated === lastFit.rotated && Math.abs(w - lastFit.w) <= 2) {
    h = Math.min(h, lastFit.h);
  }
  stageRotated = rotated;
  // Palco 1280×720 estendido ao máximo que cabe, sem distorcer, centrado.
  stageScale = rotated ? Math.min(w / 720, h / 1280) : Math.min(w / 1280, h / 720);
  stage.style.transform = "translate(-50%,-50%) rotate(" + (rotated ? 90 : 0) + "deg) scale(" + stageScale + ")";
  const rect = stage.getBoundingClientRect();
  stageCenter = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  lastFit = { w, h, rotated };
  if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
}
window.addEventListener("resize", fitStage);
if (window.visualViewport) window.visualViewport.addEventListener("resize", fitStage);
window.addEventListener("orientationchange", () => {
  lastFit = null; fitStage();
  setTimeout(() => { lastFit = null; fitStage(); }, 80);
  setTimeout(() => { lastFit = null; fitStage(); }, 350);
});
window.addEventListener("scroll", () => window.scrollTo(0, 0), { passive: true });
// Página fixa de verdade: arrastar o dedo nunca rola a página (nem
// pull-to-refresh). Só a lista da loja e os campos de texto escapam.
document.addEventListener("touchmove", (e) => {
  if (e.target.closest && e.target.closest("#shop-grid, input, textarea")) return;
  e.preventDefault();
}, { passive: false });
document.addEventListener("gesturestart", (e) => e.preventDefault());
fitStage();
function toStage(clientX, clientY) {
  const dx = clientX - stageCenter.x, dy = clientY - stageCenter.y;
  if (!stageRotated) return { x: 640 + dx / stageScale, y: 360 + dy / stageScale };
  return { x: 640 + dy / stageScale, y: 360 - dx / stageScale };
}

let toastTimer = null;
function toast(msg, ms) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), ms || 2600);
}
function showScreen(name) {
  for (const n of ["menu", "shop", "game", "pin"]) $("screen-" + n).classList.toggle("hidden", n !== name);
}

/* ---------------- Desenho dos tacos ---------------- */
function seededRand(seed) {
  let s = 0;
  for (let i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
/* Taco horizontal, ponta fina à direita, base temática à esquerda. */
function drawCueArt(ctx, cue, x, y, len, thick) {
  const [c1, c2, c3] = cue.colors;
  const tipX = x + len, buttLen = len * 0.42, shaftX = x + buttLen;
  const hButt = thick, hTip = Math.max(2.5, thick * 0.34);
  const taper = (x0, x1, h0, h1) => {
    ctx.beginPath();
    ctx.moveTo(x0, y - h0 / 2); ctx.lineTo(x1, y - h1 / 2);
    ctx.lineTo(x1, y + h1 / 2); ctx.lineTo(x0, y + h0 / 2);
    ctx.closePath();
  };
  const shade = (x0, x1, h0, h1, fill) => {
    taper(x0, x1, h0, h1);
    ctx.fillStyle = fill; ctx.fill();
    const g = ctx.createLinearGradient(0, y - h0 / 2, 0, y + h0 / 2);
    g.addColorStop(0, "rgba(255,255,255,.5)"); g.addColorStop(0.38, "rgba(255,255,255,0)");
    g.addColorStop(1, "rgba(0,0,0,.34)");
    taper(x0, x1, h0, h1); ctx.fillStyle = g; ctx.fill();
  };
  // haste clara de madeira
  shade(shaftX, tipX - 14, thick * 0.72, hTip, "#ecd9ae");
  // virola marfim + ponteira de couro
  shade(tipX - 14, tipX - 4, hTip * 1.15, hTip, "#fff8ea");
  shade(tipX - 4, tipX, hTip, hTip * 0.92, "#7a4a2b");
  // base temática (recortada no formato afunilado)
  ctx.save();
  taper(x, shaftX, hButt, thick * 0.72); ctx.clip();
  ctx.fillStyle = c1; ctx.fillRect(x, y - hButt / 2, buttLen, hButt);
  const rnd = seededRand(cue.id);
  const bx = x, bw = buttLen, by = y - hButt / 2, bh = hButt;
  if (cue.id === "macaxeira") {
    ctx.fillStyle = c2; ctx.fillRect(bx + bw * 0.3, by, bw * 0.45, bh);
    ctx.fillStyle = c3; ctx.fillRect(bx + bw * 0.75, by, bw * 0.12, bh);
    ctx.strokeStyle = "rgba(90,50,20,.5)"; ctx.lineWidth = 1.4;
    for (let i = 0; i < 5; i++) { ctx.beginPath(); ctx.moveTo(bx + rnd() * bw * 0.3, by + rnd() * bh); ctx.lineTo(bx + rnd() * bw * 0.3, by + rnd() * bh); ctx.stroke(); }
  } else if (cue.id === "patinho") {
    ctx.fillStyle = c3; ctx.beginPath(); ctx.ellipse(bx + bw * 0.34, y, bw * 0.2, bh * 0.36, 0, 0, 7); ctx.fill();
    ctx.fillStyle = c2; ctx.beginPath(); ctx.ellipse(bx + bw * 0.52, y + bh * 0.05, bw * 0.11, bh * 0.17, 0, 0, 7); ctx.fill();
    ctx.fillStyle = "#212121"; ctx.beginPath(); ctx.arc(bx + bw * 0.4, y - bh * 0.16, 2.6, 0, 7); ctx.fill();
  } else if (cue.id === "pica-pau") {
    ctx.fillStyle = c2; ctx.fillRect(bx, by, bw * 0.34, bh);
    ctx.fillStyle = c3; ctx.fillRect(bx + bw * 0.34, by, bw * 0.3, bh);
    ctx.fillStyle = "#fdd835"; ctx.beginPath();
    ctx.moveTo(bx + bw * 0.64, y - bh * 0.18); ctx.lineTo(bx + bw * 0.86, y); ctx.lineTo(bx + bw * 0.64, y + bh * 0.18); ctx.closePath(); ctx.fill();
  } else if (cue.id === "girassol") {
    for (let f = 0; f < 3; f++) {
      const fx = bx + bw * (0.2 + f * 0.3), fr = bh * 0.3;
      ctx.fillStyle = "#ffca28";
      for (let p = 0; p < 10; p++) {
        const a = p / 10 * Math.PI * 2;
        ctx.beginPath(); ctx.ellipse(fx + Math.cos(a) * fr * 0.95, y + Math.sin(a) * fr * 0.95, fr * 0.42, fr * 0.2, a, 0, 7); ctx.fill();
      }
      ctx.fillStyle = c2; ctx.beginPath(); ctx.arc(fx, y, fr * 0.55, 0, 7); ctx.fill();
    }
  } else if (cue.id === "beijo") {
    for (let i = 0; i < 6; i++) {
      const kx = bx + bw * (0.12 + i * 0.16), ky = y + (i % 2 ? -bh * 0.16 : bh * 0.16), s = bh * 0.3;
      ctx.fillStyle = i % 2 ? c2 : "#f48fb1";
      ctx.beginPath(); ctx.ellipse(kx - s * 0.28, ky, s * 0.42, s * 0.3, -0.5, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.ellipse(kx + s * 0.28, ky, s * 0.42, s * 0.3, 0.5, 0, 7); ctx.fill();
    }
  } else if (cue.id === "caca-palavras") {
    ctx.fillStyle = c2; ctx.font = "bold " + Math.round(bh * 0.34) + "px monospace"; ctx.textBaseline = "middle";
    const rows = ["AMANDAXQ", "ZAMORWKP", "GIOVANNA"];
    rows.forEach((row, r) => {
      for (let i = 0; i < row.length; i++) {
        const hot = r === 0 && i < 6 || r === 1 && i >= 1 && i < 5 || r === 2;
        ctx.fillStyle = hot ? "#c2185b" : "rgba(59,16,50,.55)";
        ctx.fillText(row[i], bx + 8 + i * (bw - 16) / 8, by + bh * (0.22 + r * 0.28));
      }
    });
  } else if (cue.id === "aborgue") {
    const layers = ["#e8a34c", "#7ac74f", "#c0392b", "#f7d154", "#6d4c41", "#e8a34c"];
    layers.forEach((col, i) => { ctx.fillStyle = col; ctx.fillRect(bx + bw * i / layers.length, by, bw / layers.length + 1, bh); });
    ctx.fillStyle = "rgba(255,246,220,.9)";
    for (let i = 0; i < 8; i++) { ctx.beginPath(); ctx.ellipse(bx + rnd() * bw * 0.16, by + rnd() * bh, 3, 1.8, rnd(), 0, 7); ctx.fill(); }
  } else if (cue.id === "swift") {
    const g = ctx.createLinearGradient(bx, by, bx + bw, by + bh);
    g.addColorStop(0, "#f8bbd0"); g.addColorStop(0.55, "#ce93d8"); g.addColorStop(1, "#b388ff");
    ctx.fillStyle = g; ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = "#fff";
    for (let i = 0; i < 26; i++) { const sx = bx + rnd() * bw, sy = by + rnd() * bh, r = 1 + rnd() * 2.2; ctx.beginPath(); ctx.arc(sx, sy, r, 0, 7); ctx.fill(); }
  } else if (cue.id === "universo") {
    const g = ctx.createRadialGradient(bx + bw * 0.6, y, 4, bx + bw * 0.6, y, bw * 0.75);
    g.addColorStop(0, "rgba(244,143,177,.85)"); g.addColorStop(0.5, "rgba(126,87,194,.55)"); g.addColorStop(1, "rgba(16,23,54,0)");
    ctx.fillStyle = g; ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = "#fff";
    for (let i = 0; i < 34; i++) { ctx.beginPath(); ctx.arc(bx + rnd() * bw, by + rnd() * bh, 0.8 + rnd() * 1.7, 0, 7); ctx.fill(); }
  } else if (cue.id === "titinho") {
    ctx.fillStyle = c3; ctx.fillRect(bx + bw * 0.42, by, bw * 0.58, bh);
    // orelhas escuras
    ctx.fillStyle = c2;
    ctx.beginPath(); ctx.moveTo(bx + bw * 0.1, by + 2); ctx.lineTo(bx + bw * 0.2, by - 2); ctx.lineTo(bx + bw * 0.26, by + bh * 0.3); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(bx + bw * 0.1, by + bh - 2); ctx.lineTo(bx + bw * 0.2, by + bh + 2); ctx.lineTo(bx + bw * 0.26, by + bh * 0.7); ctx.closePath(); ctx.fill();
    // máscara escura do rosto
    ctx.beginPath(); ctx.ellipse(bx + bw * 0.24, y, bw * 0.17, bh * 0.46, 0, 0, 7); ctx.fill();
    // olhinhos bem grandões e pretos, com brilho
    for (const sgn of [-1, 1]) {
      const ex = bx + bw * 0.24, ey = y + sgn * bh * 0.2, er = bh * 0.17;
      ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(ex, ey, er * 1.12, 0, 7); ctx.fill();
      ctx.fillStyle = "#000"; ctx.beginPath(); ctx.arc(ex, ey, er, 0, 7); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(ex - er * 0.32, ey - er * 0.32, er * 0.34, 0, 7); ctx.fill();
    }
    // patinha
    ctx.fillStyle = c2;
    ctx.beginPath(); ctx.ellipse(bx + bw * 0.78, y, bw * 0.07, bh * 0.2, 0, 0, 7); ctx.fill();
    for (let i = -1; i <= 1; i++) { ctx.beginPath(); ctx.arc(bx + bw * 0.86, y + i * bh * 0.22, bh * 0.09, 0, 7); ctx.fill(); }
  }
  ctx.restore();
  // verniz/brilho cilíndrico sobre a base + anel metálico + borracha
  const g2 = ctx.createLinearGradient(0, y - hButt / 2, 0, y + hButt / 2);
  g2.addColorStop(0, "rgba(255,255,255,.45)"); g2.addColorStop(0.4, "rgba(255,255,255,0)"); g2.addColorStop(1, "rgba(0,0,0,.3)");
  taper(x, shaftX, hButt, thick * 0.72); ctx.fillStyle = g2; ctx.fill();
  shade(shaftX - 7, shaftX, thick * 0.76, thick * 0.72, "#d4af37");
  shade(x, x + 9, hButt, hButt * 0.98, "#263238");
}

/* ---------------- Menu e loja ---------------- */
function renderMenu() {
  for (const name of PLAYERS) {
    const btn = $(name === "Amanda" ? "btn-amanda" : "btn-giovanna");
    btn.textContent = "Eu sou " + name + (me === name ? " ✓" : "");
    btn.classList.toggle("selected", me === name);
  }
  // pílulas com o progresso de quem está selecionada (ou zeradas, como na foto)
  const p = me ? store.profiles[me] : { coins: 0, wins: 0, losses: 0, cue: "macaxeira" };
  const r = rankOf(p.wins);
  $("pill-coins").innerHTML = '🪙 <b class="pill-coins-value">' + p.coins + (p.coins === 1 ? " moeda" : " moedas") + "</b>";
  $("pill-rank").textContent = "💎 " + r.name;
  $("pill-cue").textContent = "Taco " + cueById(p.cue).name;
  $("pill-record").textContent = p.wins + "V · " + p.losses + "D";
  const ready = !!me && unlocked;
  for (const id of ["btn-create", "btn-join", "btn-train", "btn-shop"]) $(id).disabled = !ready;
  $("menu-hint").textContent = ready ? "" : me ? "Digite seu PIN para continuar 🔐" : "Toque no seu nome para começar.";
  $("sync-status").textContent = syncMsg;
  $("btn-lock").classList.toggle("hidden", !ready);
  // dica de controle só no computador; no celular, sem parágrafo de instruções
  $("menu-device-hint").classList.toggle("hidden", IS_TOUCH);
}
function selectPlayer(name) {
  AudioFX.ensure();
  if (me === name && unlocked) { renderMenu(); return; }
  me = name; store.last = name; saveStore();
  beginUnlock(name);
}
$("btn-lock").addEventListener("click", () => {
  clearSession();
  unlocked = false; cloudAuth = null; localOnly = false;
  me = null; store.last = null; saveStore();
  setSyncMsg("");
  renderMenu();
});
for (const b of document.querySelectorAll(".pin-pad [data-digit]")) {
  b.addEventListener("click", () => {
    const v = $("pin-input").value;
    if (v.length < 4) setPinValue(v + b.dataset.digit);
    if ($("pin-input").value.length === 4) submitPin();
  });
}
$("pin-back").addEventListener("click", () => setPinValue($("pin-input").value.slice(0, -1)));
$("pin-ok").addEventListener("click", submitPin);
$("pin-input").addEventListener("input", (e) => setPinValue(e.target.value.replace(/\D/g, "").slice(0, 4)));
$("pin-input").addEventListener("keydown", (e) => { if (e.key === "Enter") submitPin(); });
$("pin-cancel").addEventListener("click", () => {
  pinState = null;
  me = null; store.last = null; saveStore();
  setSyncMsg("");
  renderMenu();
  showScreen("menu");
});
$("btn-amanda").addEventListener("click", () => selectPlayer("Amanda"));
$("btn-giovanna").addEventListener("click", () => selectPlayer("Giovanna"));

function renderShop() {
  const p = myProfile();
  $("shop-coins").textContent = "🪙 " + p.coins;
  const grid = $("shop-grid");
  grid.innerHTML = "";
  const statNames = ["Força", "Precisão", "Efeito", "Controle"];
  for (const cue of CUES) {
    const owned = p.owned.includes(cue.id), equipped = p.cue === cue.id;
    const card = document.createElement("div");
    card.className = "cue-card" + (equipped ? " equipped" : "");
    card.innerHTML =
      '<div class="cue-top"><span class="cue-name">' + cue.name + '</span><span class="cue-price">' +
      (cue.price === 0 ? "grátis" : "🪙 " + cue.price) + "</span></div>" +
      '<canvas width="520" height="52"></canvas>' +
      '<div class="cue-stats">' + cue.stats.map((s, i) =>
        "<div>" + statNames[i] + " " + s + '<div class="stat-bar"><i style="width:' + s + '%"></i></div></div>').join("") + "</div>";
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-small cue-action";
    btn.textContent = equipped ? "Equipado ✓" : owned ? "Equipar" : "Comprar";
    btn.disabled = equipped;
    btn.addEventListener("click", () => {
      const prof = myProfile();
      if (!prof.owned.includes(cue.id)) {
        if (prof.coins < cue.price) {
          $("shop-msg").textContent = "Moedas insuficientes: faltam " + (cue.price - prof.coins) + " 🪙. Vença partidas para ganhar 75 por vitória!";
          return;
        }
        prof.coins -= cue.price; prof.owned.push(cue.id);
        $("shop-msg").textContent = "Você comprou o taco " + cue.name + "! 🎉";
      } else {
        $("shop-msg").textContent = "";
      }
      prof.cue = cue.id; progressChanged(); renderShop(); renderMenu();
    });
    card.appendChild(btn);
    grid.appendChild(card);
    const cv = card.querySelector("canvas");
    drawCueArt(cv.getContext("2d"), cue, 8, 26, 504, 34);
  }
}
$("btn-shop").addEventListener("click", () => { $("shop-msg").textContent = ""; renderShop(); showScreen("shop"); });
$("btn-shop-back").addEventListener("click", () => { renderMenu(); showScreen("menu"); });

function syncMuteButtons() {
  const label = AudioFX.muted ? "🔇" : "🔊";
  $("btn-mute-menu").textContent = label + " Som";
  $("btn-mute-game").textContent = label;
}
for (const id of ["btn-mute-menu", "btn-mute-game"]) {
  $(id).addEventListener("click", () => { AudioFX.muted = !AudioFX.muted; AudioFX.ensure(); syncMuteButtons(); });
}
syncMuteButtons();

/* ---------------- Mesa e física ---------------- */
const CV = $("table"), CTX = CV.getContext("2d");
const TW = 960, TH = 540;
const RAIL = 44;                       // largura da tabela (madeira+borracha)
const PX0 = RAIL, PX1 = TW - RAIL, PY0 = RAIL, PY1 = TH - RAIL;
const BALL_R = 13;
const POCKETS = [
  { x: PX0 - 4, y: PY0 - 4, r: 25 }, { x: TW / 2, y: PY0 - 10, r: 22 }, { x: PX1 + 4, y: PY0 - 4, r: 25 },
  { x: PX0 - 4, y: PY1 + 4, r: 25 }, { x: TW / 2, y: PY1 + 10, r: 22 }, { x: PX1 + 4, y: PY1 + 4, r: 25 },
];
const BALL_COLORS = { 1: "#f9a825", 2: "#1565c0", 3: "#c62828", 4: "#6a1b9a", 5: "#ef6c00", 6: "#2e7d32", 7: "#8e2434", 8: "#212121",
  9: "#f9a825", 10: "#1565c0", 11: "#c62828", 12: "#6a1b9a", 13: "#ef6c00", 14: "#2e7d32", 15: "#8e2434" };
const groupOf = (n) => n === 0 ? null : n === 8 ? "eight" : n < 8 ? "solids" : "stripes";

function rackBalls() {
  const balls = [{ n: 0, x: PX0 + (PX1 - PX0) * 0.25, y: TH / 2, vx: 0, vy: 0, pocketed: false, q: initialBallOrientation(0), visualSpin: null }];
  const order = [1, 9, 2, 10, 8, 3, 11, 4, 12, 5, 13, 6, 14, 7, 15];
  const apexX = PX0 + (PX1 - PX0) * 0.72, cy = TH / 2, dx = BALL_R * 1.74, dy = BALL_R * 2.02;
  let i = 0;
  for (let col = 0; col < 5; col++) {
    for (let row = 0; row <= col; row++) {
      const n = order[i++];
      balls.push({ n, x: apexX + col * dx, y: cy + (row - col / 2) * dy, vx: 0, vy: 0, pocketed: false, q: initialBallOrientation(n), visualSpin: null });
    }
  }
  return balls;
}

/* Mesa pré-renderizada uma única vez (sem piscar, 60fps folgado). */
const tableSprite = document.createElement("canvas");
tableSprite.width = TW; tableSprite.height = TH;
(function paintTable() {
  const c = tableSprite.getContext("2d");
  const wood = c.createLinearGradient(0, 0, TW, TH);
  wood.addColorStop(0, "#6d3b1f"); wood.addColorStop(0.5, "#8a5028"); wood.addColorStop(1, "#5d3018");
  c.fillStyle = wood;
  c.beginPath(); c.roundRect(0, 0, TW, TH, 30); c.fill();
  c.strokeStyle = "rgba(255,220,170,.35)"; c.lineWidth = 2;
  c.beginPath(); c.roundRect(7, 7, TW - 14, TH - 14, 24); c.stroke();
  // pano azul
  const cloth = c.createRadialGradient(TW / 2, TH / 2, 80, TW / 2, TH / 2, TW * 0.62);
  cloth.addColorStop(0, "#2f7fd0"); cloth.addColorStop(0.7, "#1d63b4"); cloth.addColorStop(1, "#174f92");
  c.fillStyle = cloth;
  c.fillRect(PX0 - 16, PY0 - 16, PX1 - PX0 + 32, PY1 - PY0 + 32);
  // borrachas das tabelas
  c.fillStyle = "#1a5aa8";
  const cushion = (x, y, w, h) => { c.beginPath(); c.roundRect(x, y, w, h, 7); c.fill(); };
  cushion(PX0 + 26, PY0 - 17, TW / 2 - PX0 - 56, 17);
  cushion(TW / 2 + 30, PY0 - 17, TW / 2 - PX0 - 56, 17);
  cushion(PX0 + 26, PY1, TW / 2 - PX0 - 56, 17);
  cushion(TW / 2 + 30, PY1, TW / 2 - PX0 - 56, 17);
  cushion(PX0 - 17, PY0 + 26, 17, PY1 - PY0 - 52);
  cushion(PX1, PY0 + 26, 17, PY1 - PY0 - 52);
  c.strokeStyle = "rgba(255,255,255,.28)"; c.lineWidth = 1.6;
  c.strokeRect(PX0, PY0, PX1 - PX0, PY1 - PY0);
  // linha da saída + ponto central
  c.strokeStyle = "rgba(255,255,255,.2)";
  c.beginPath(); c.moveTo(PX0 + (PX1 - PX0) * 0.25, PY0); c.lineTo(PX0 + (PX1 - PX0) * 0.25, PY1); c.stroke();
  c.fillStyle = "rgba(255,255,255,.5)";
  for (const [x, y] of [[TW / 2, TH / 2], [PX0 + (PX1 - PX0) * 0.72, TH / 2]]) {
    c.beginPath(); c.arc(x, y, 3.4, 0, 7); c.fill();
  }
  // diamantes nas tabelas
  c.fillStyle = "#f5e6c8";
  for (let i = 1; i < 8; i++) {
    if (i === 4) continue;
    const x = PX0 + (PX1 - PX0) * i / 8;
    for (const y of [RAIL / 2 - 4, TH - RAIL / 2 + 4]) {
      c.save(); c.translate(x, y); c.rotate(Math.PI / 4); c.fillRect(-4, -4, 8, 8); c.restore();
    }
  }
  for (let i = 1; i < 4; i++) {
    const y = PY0 + (PY1 - PY0) * i / 4;
    for (const x of [RAIL / 2 - 4, TW - RAIL / 2 + 4]) {
      c.save(); c.translate(x, y); c.rotate(Math.PI / 4); c.fillRect(-4, -4, 8, 8); c.restore();
    }
  }
  // caçapas
  for (const p of POCKETS) {
    const g = c.createRadialGradient(p.x, p.y, 2, p.x, p.y, p.r);
    g.addColorStop(0, "#000"); g.addColorStop(0.78, "#0a0a12"); g.addColorStop(1, "#3a2a1a");
    c.fillStyle = g; c.beginPath(); c.arc(p.x, p.y, p.r, 0, 7); c.fill();
    c.strokeStyle = "#c9a227"; c.lineWidth = 3;
    c.beginPath(); c.arc(p.x, p.y, p.r - 1, 0, 7); c.stroke();
  }
})();

/* ---------------- Bolas 3D: rolamento real ----------------
   Cada bola guarda sua orientação num quaternion (b.q). A cada passo da
   física a orientação gira em torno do eixo horizontal perpendicular à
   velocidade, com velocidade angular = velocidade / raio (rolar sem
   deslizar). A textura da bola (cor, listra, círculo do número, pontinhos
   da branca) é pré-renderizada num cubemap; ao desenhar, cada pixel do
   sprite é mapeado de volta pra superfície da esfera já girada, então as
   marcações atravessam a face visível, encolhem na borda (foreshortening)
   e somem por trás — nada de girar em 2D nem deslizar.
   Eixos: x = direita da tela, y = baixo da tela, z = em direção a quem vê
   (vista de cima da mesa). Quaternion no formato [w, x, y, z]. */
/* BALL3D-BEGIN (matemática pura, testável em Node) */
function quatMul(a, b) { // aplica b primeiro, depois a (referencial do mundo)
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}
function quatAxisAngle(ax, ay, az, ang) {
  const s = Math.sin(ang / 2);
  return [Math.cos(ang / 2), ax * s, ay * s, az * s];
}
function quatRotateVec(q, v) {
  const [w, x, y, z] = q;
  const ix = w * v[0] + y * v[2] - z * v[1];
  const iy = w * v[1] + z * v[0] - x * v[2];
  const iz = w * v[2] + x * v[1] - y * v[0];
  const iw = -x * v[0] - y * v[1] - z * v[2];
  return [
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x,
  ];
}
function initialBallOrientation(n) {
  if (n === 0) return quatAxisAngle(0.3, 1, 0.15, 0.5);
  // orientação inicial variada e determinística por número da bola
  const a = Math.sin(n * 127.1) * 43758.5453, b = Math.sin(n * 311.7) * 12543.123;
  let ax = (a - Math.floor(a)) * 2 - 1, ay = (b - Math.floor(b)) * 2 - 1, az = 0.45;
  const l = Math.hypot(ax, ay, az) || 1;
  return quatAxisAngle(ax / l, ay / l, az / l, ((a * 7) % 1 + 1) % 1 * Math.PI * 1.6);
}
/* Gira a orientação da bola conforme a velocidade (rolar sem deslizar:
   ω = (-vy, vx, 0) / raio) + giro extra visual da branca (follow/draw/
   lateral, em b.visualSpin, rad/s), que decai com o atrito do pano. */
function updateBallOrientation(b, h) {
  let wx = -b.vy / BALL_R, wy = b.vx / BALL_R, wz = 0;
  if (b.visualSpin) {
    wx += b.visualSpin.x; wy += b.visualSpin.y; wz += b.visualSpin.z;
    const decay = Math.exp(-1.55 * h);
    b.visualSpin.x *= decay; b.visualSpin.y *= decay; b.visualSpin.z *= decay;
    if (Math.hypot(b.visualSpin.x, b.visualSpin.y, b.visualSpin.z) < 0.06) b.visualSpin = null;
  }
  const w = Math.hypot(wx, wy, wz);
  if (w < 1e-9) return;
  const dq = quatAxisAngle(wx / w, wy / w, wz / w, w * h);
  const q = quatMul(dq, b.q);
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  b.q = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}
const _hexCache = {};
function hexRgb(hex) {
  if (!_hexCache[hex]) _hexCache[hex] = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  return _hexCache[hex];
}
const _smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const _mix = (c1, c2, t) => [c1[0] + (c2[0] - c1[0]) * t, c1[1] + (c2[1] - c1[1]) * t, c1[2] + (c2[2] - c1[2]) * t];
const CUE_DOTS = [
  { d: [0, 0, 1], c: [216, 27, 96] }, { d: [0, 0, -1], c: [216, 27, 96] },
  { d: [1, 0, 0], c: [21, 101, 192] }, { d: [-1, 0, 0], c: [21, 101, 192] },
  { d: [0, -1, 0], c: [216, 27, 96] }, { d: [0, 1, 0], c: [21, 101, 192] },
];
/* Cor da superfície da bola n no ponto unitário (px,py,pz) do corpo dela. */
function ballColorAt(n, px, py, pz) {
  const WHITE = [253, 253, 248];
  if (n === 0) {
    let col = WHITE;
    for (const dot of CUE_DOTS) {
      const d = px * dot.d[0] + py * dot.d[1] + pz * dot.d[2];
      const t = _smooth(0.981, 0.9905, d);
      if (t > 0) col = _mix(col, dot.c, t);
    }
    return col;
  }
  const col = hexRgb(BALL_COLORS[n]);
  let base;
  if (n > 8) base = _mix(col, WHITE, _smooth(0.535, 0.575, Math.abs(py))); // listra equatorial
  else base = col;
  // círculo branco do número dos dois lados (±z do corpo)
  return _mix(base, WHITE, _smooth(0.822, 0.848, Math.abs(pz)));
}
/* Cubemap: face 0=+z 1=-z 2=+x 3=-x 4=+y 5=-y; u,v em [-1,1]. */
function cubeFaceUV(px, py, pz) {
  const ax = Math.abs(px), ay = Math.abs(py), az = Math.abs(pz);
  if (az >= ax && az >= ay) return pz >= 0 ? [0, px / pz, py / pz] : [1, px / pz, -py / pz];
  if (ax >= ay) return px >= 0 ? [2, -pz / px, py / px] : [3, -pz / px, -py / px];
  return py >= 0 ? [4, px / py, pz / py] : [5, -px / py, pz / py];
}
function cubeFaceDir(face, u, v) {
  let x, y, z;
  if (face === 0) { x = u; y = v; z = 1; }
  else if (face === 1) { x = -u; y = v; z = -1; }
  else if (face === 2) { x = 1; y = v; z = -u; }
  else if (face === 3) { x = -1; y = v; z = u; }
  else if (face === 4) { x = u; y = 1; z = v; }
  else { x = u; y = -1; z = -v; }
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}
/* BALL3D-END */

/* Texturas pré-renderizadas uma vez por bola (cubemap 6×128²). */
const BALL_TEX = 128;
const _ballTextures = {};
function ballTexture(n) {
  if (_ballTextures[n]) return _ballTextures[n];
  const faces = [];
  for (let f = 0; f < 6; f++) {
    const cv = document.createElement("canvas");
    cv.width = cv.height = BALL_TEX;
    const c = cv.getContext("2d");
    const img = c.createImageData(BALL_TEX, BALL_TEX);
    const data = img.data;
    for (let ty = 0; ty < BALL_TEX; ty++) {
      const v = (ty + 0.5) / (BALL_TEX / 2) - 1;
      for (let tx = 0; tx < BALL_TEX; tx++) {
        const u = (tx + 0.5) / (BALL_TEX / 2) - 1;
        const d = cubeFaceDir(f, u, v);
        const col = ballColorAt(n, d[0], d[1], d[2]);
        const i = (ty * BALL_TEX + tx) * 4;
        data[i] = col[0]; data[i + 1] = col[1]; data[i + 2] = col[2]; data[i + 3] = 255;
      }
    }
    c.putImageData(img, 0, 0);
    if (n > 0 && (f === 0 || f === 1)) {
      // número desenhado na face do círculo (±z): gira junto com a esfera
      c.fillStyle = "#212121";
      c.font = "700 " + (n > 9 ? 40 : 48) + "px Arial, sans-serif";
      c.textAlign = "center"; c.textBaseline = "middle";
      c.fillText(String(n), BALL_TEX / 2, BALL_TEX / 2 + 2);
    }
    faces.push(c.getImageData(0, 0, BALL_TEX, BALL_TEX).data);
  }
  _ballTextures[n] = faces;
  return faces;
}

/* Geometria do sprite pré-calculada: normal, luz fixa e alpha da borda
   por pixel. Sprite de 52px (2× o diâmetro lógico) desenhado reduzido —
   nítido no celular sem custo de per-pixel em resolução cheia. */
const BALL_SPR = 52;
const _sprGeo = (() => {
  const half = BALL_SPR / 2;
  const L = [-0.42, -0.52, 0.74], ll = Math.hypot(L[0], L[1], L[2]);
  const lx = L[0] / ll, ly = L[1] / ll, lz = L[2] / ll;
  let hx = lx, hy = ly, hz = lz + 1;
  const hl = Math.hypot(hx, hy, hz); hx /= hl; hy /= hl; hz /= hl;
  const idx = [], nxA = [], nyA = [], nzA = [], shA = [], spA = [], alA = [];
  for (let y = 0; y < BALL_SPR; y++) {
    for (let x = 0; x < BALL_SPR; x++) {
      const nx = (x + 0.5) / half - 1, ny = (y + 0.5) / half - 1;
      const r2 = nx * nx + ny * ny;
      if (r2 > 1.08) continue;
      const nz = Math.sqrt(Math.max(0, 1 - r2));
      const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
      idx.push((y * BALL_SPR + x) * 4);
      nxA.push(nx); nyA.push(ny); nzA.push(nz);
      shA.push(0.6 + 0.52 * diff);
      spA.push(Math.pow(Math.max(0, nx * hx + ny * hy + nz * hz), 70) * 95);
      alA.push(Math.round(clamp((1 - Math.sqrt(r2)) * half + 0.5, 0, 1) * 255));
    }
  }
  return {
    n: idx.length,
    idx: new Uint32Array(idx),
    nx: new Float32Array(nxA), ny: new Float32Array(nyA), nz: new Float32Array(nzA),
    shade: new Float32Array(shA), spec: new Float32Array(spA), alpha: new Uint8Array(alA),
  };
})();

/* Re-renderiza o sprite só quando a orientação mudou de verdade;
   bola parada reaproveita o sprite (60fps folgado, sem piscar).
   Loop quente sem alocação: geometria em arrays tipados e seleção
   de face do cubemap inline. */
function renderBallSprite(b) {
  if (!b.sprite) {
    b.sprite = document.createElement("canvas");
    b.sprite.width = b.sprite.height = BALL_SPR;
    b.spriteCtx = b.sprite.getContext("2d");
    b.spriteImg = b.spriteCtx.createImageData(BALL_SPR, BALL_SPR);
    b.spriteQ = null;
  }
  const q = b.q;
  if (b.spriteQ) {
    const dot = Math.abs(q[0] * b.spriteQ[0] + q[1] * b.spriteQ[1] + q[2] * b.spriteQ[2] + q[3] * b.spriteQ[3]);
    if (dot > 0.99995) return; // girou menos de ~0,6°: sprite atual serve
  }
  const faces = ballTexture(b.n);
  const [w, x, y, z] = q;
  // matriz de rotação da orientação; o ponto do corpo é Rᵀ · normal da tela
  const r00 = 1 - 2 * (y * y + z * z), r01 = 2 * (x * y - w * z), r02 = 2 * (x * z + w * y);
  const r10 = 2 * (x * y + w * z), r11 = 1 - 2 * (x * x + z * z), r12 = 2 * (y * z - w * x);
  const r20 = 2 * (x * z - w * y), r21 = 2 * (y * z + w * x), r22 = 1 - 2 * (x * x + y * y);
  const data = b.spriteImg.data;
  const G = _sprGeo, IDX = G.idx, NX = G.nx, NY = G.ny, NZ = G.nz, SH = G.shade, SP = G.spec, AL = G.alpha;
  for (let k = 0; k < G.n; k++) {
    const nx = NX[k], ny = NY[k], nz = NZ[k];
    const px = r00 * nx + r10 * ny + r20 * nz;
    const py = r01 * nx + r11 * ny + r21 * nz;
    const pz = r02 * nx + r12 * ny + r22 * nz;
    const ax = px < 0 ? -px : px, ay = py < 0 ? -py : py, az = pz < 0 ? -pz : pz;
    let face, u, v;
    if (az >= ax && az >= ay) { if (pz >= 0) { face = 0; u = px / pz; v = py / pz; } else { face = 1; u = px / pz; v = -py / pz; } }
    else if (ax >= ay) { if (px >= 0) { face = 2; u = -pz / px; v = py / px; } else { face = 3; u = -pz / px; v = -py / px; } }
    else { if (py >= 0) { face = 4; u = px / py; v = pz / py; } else { face = 5; u = -px / py; v = pz / py; } }
    let tx = ((u + 1) * 64) | 0, ty = ((v + 1) * 64) | 0;
    if (tx < 0) tx = 0; else if (tx > 127) tx = 127;
    if (ty < 0) ty = 0; else if (ty > 127) ty = 127;
    const src = faces[face], si = (ty * 128 + tx) * 4, di = IDX[k];
    const sh = SH[k], sp = SP[k];
    data[di] = src[si] * sh + sp;
    data[di + 1] = src[si + 1] * sh + sp;
    data[di + 2] = src[si + 2] * sh + sp;
    data[di + 3] = AL[k];
  }
  b.spriteCtx.putImageData(b.spriteImg, 0, 0);
  b.spriteQ = [q[0], q[1], q[2], q[3]];
}

function drawBall(c, b) {
  const r = BALL_R;
  // sombra no pano
  c.fillStyle = "rgba(0,0,0,.32)";
  c.beginPath(); c.ellipse(b.x + 2.5, b.y + 3.5, r * 0.96, r * 0.9, 0, 0, 7); c.fill();
  renderBallSprite(b);
  c.drawImage(b.sprite, b.x - r, b.y - r, r * 2, r * 2);
}

/* ---------------- Animação da bola caindo na caçapa ----------------
   A física/regras resolvem na hora (bola marcada pocketed); a queda é só
   visual, por cima da mesa, enquanto as outras bolas assentam. A bola
   continua em direção ao centro da caçapa, bate no fundo do copo, afunda
   (encolhe um pouco, escurece e é recortada progressivamente pela borda
   da caçapa, como se descesse abaixo do nível do pano) e só some no
   final, já dentro do buraco. Cada bola anima independente; o evento vem
   da mesma simulação/replay nos dois aparelhos, então dispara igual. */
/* POCKET-ANIM-BEGIN (matemática pura, testável em Node) */
function pocketFallDuration(speed) {
  // LONGA e inconfundível (a versão de 0,3–0,5s passava despercebida e
  // parecia que a bola simplesmente sumia): lenta ~0,92s, rápida ~0,68s.
  return clamp(0.95 - speed / 5000, 0.68, 0.92);
}
function pocketFallState(a, now) {
  const elapsed = now - a.start;
  const t = elapsed >= a.dur - 0.001 ? 1 : clamp(elapsed / a.dur, 0, 1);
  // Três fases bem visíveis:
  //  1) 0–38%: a bola ROLA até o centro da caçapa em tamanho cheio,
  //     sem escurecer e sem recorte — impossível não ver.
  //  2) 38–82%: AFUNDA: encolhe um pouco, escurece de leve e a boca da
  //     caçapa recorta progressivamente (desce abaixo do pano).
  //  3) 82–100%: assenta no fundo com repiquezinho; fade só no finalzinho.
  const centerX = a.px + a.dirX * a.pr * 0.08, centerY = a.py + a.dirY * a.pr * 0.08;
  const backX = a.px + a.dirX * a.pr * 0.3, backY = a.py + a.dirY * a.pr * 0.3;
  let x, y, depth;
  if (t < 0.38) {
    const k = 1 - Math.pow(1 - t / 0.38, 2); // desacelera chegando no centro
    x = a.sx + (centerX - a.sx) * k;
    y = a.sy + (centerY - a.sy) * k;
    depth = 0;
  } else if (t < 0.82) {
    const k = (t - 0.38) / 0.44;
    const ease = k * k * (3 - 2 * k); // smoothstep: desce e assenta
    x = centerX + (backX - centerX) * ease;
    y = centerY + (backY - centerY) * ease;
    depth = ease;
  } else {
    const k = (t - 0.82) / 0.18;
    const bounce = Math.sin(k * Math.PI * 2) * (1 - k) * 0.1;
    x = backX - a.dirX * bounce * a.pr * 0.35;
    y = backY - a.dirY * bounce * a.pr * 0.35;
    depth = 1 - Math.sin(k * Math.PI) * 0.05 * (1 - k); // repique no fundo
  }
  depth = clamp(depth, 0, 1);
  return {
    done: elapsed >= a.dur - 0.001,
    t,
    x, y,
    depth,
    scale: 1 - 0.28 * depth,                      // afunda sem virar um pontinho
    darkness: 0.45 * depth,                       // sombra leve, bola continua visível
    alpha: t < 0.9 ? 1 : clamp(1 - (t - 0.9) / 0.1, 0, 1), // só some já dentro
    // recorte só começa na fase de afundar; antes a bola aparece inteira
    clipR: (a.pr + BALL_R) + ((a.pr - 1) - (a.pr + BALL_R)) * depth,
  };
}
/* POCKET-ANIM-END */

const pocketAnims = [];
function spawnPocketAnim(ev, now) {
  const p = POCKETS[ev.pocket];
  const ball = G.balls.find((b) => b.n === ev.n);
  let dirX = ev.vx, dirY = ev.vy;
  const dl = Math.hypot(dirX, dirY);
  if (dl > 1) { dirX /= dl; dirY /= dl; }
  else { const d = Math.hypot(p.x - ev.x, p.y - ev.y) || 1; dirX = (p.x - ev.x) / d; dirY = (p.y - ev.y) / d; }
  const dur = pocketFallDuration(ev.speed);
  const anim = {
    n: ev.n, sx: ev.x, sy: ev.y, px: p.x, py: p.y, pr: p.r,
    dirX, dirY, speed: ev.speed, dur, start: now,
    // som no momento da queda: rápida bate logo, lenta desce e depois toca
    soundAt: now + dur * 0.45, // toc quando começa a afundar de verdade
    soundPlayed: false,
    // cópia visual da bola (orientação continua girando na queda, sem
    // depender do objeto da física — a branca pode voltar pra bola na mão)
    ghost: { n: ev.n, x: ev.x, y: ev.y, vx: ev.vx, vy: ev.vy, q: ball ? [...ball.q] : initialBallOrientation(ev.n), visualSpin: null },
    prevX: ev.x, prevY: ev.y,
  };
  anim.state = pocketFallState(anim, now); // já desenha neste quadro, sem sumir
  pocketAnims.push(anim);
  startLoop(); // garante quadros pintando até a queda terminar
}
function updatePocketAnims(now, dt) {
  for (let i = pocketAnims.length - 1; i >= 0; i--) {
    const a = pocketAnims[i];
    if (!a.soundPlayed && now >= a.soundAt) { a.soundPlayed = true; AudioFX.pocket(a.speed); }
    const st = pocketFallState(a, now);
    if (st.done) { pocketAnims.splice(i, 1); continue; }
    // orientação continua rolando conforme o deslocamento da queda
    if (dt > 0) {
      a.ghost.vx = (st.x - a.prevX) / dt;
      a.ghost.vy = (st.y - a.prevY) / dt;
      updateBallOrientation(a.ghost, dt);
    }
    a.prevX = st.x; a.prevY = st.y;
    a.state = st;
  }
}
function drawPocketAnims(c) {
  for (const a of pocketAnims) {
    const st = a.state;
    if (!st) continue;
    const r = BALL_R * st.scale;
    c.save();
    // recorte progressivo pela boca da caçapa: a borda vai engolindo a bola
    c.beginPath(); c.arc(a.px, a.py, st.clipR, 0, 7); c.clip();
    c.globalAlpha = st.alpha;
    renderBallSprite(a.ghost);
    c.drawImage(a.ghost.sprite, st.x - r, st.y - r, r * 2, r * 2);
    // escurece conforme desce (luz do pano não alcança o fundo)
    if (st.darkness > 0.01) {
      c.fillStyle = "rgba(2,2,8," + st.darkness.toFixed(3) + ")";
      c.beginPath(); c.arc(st.x, st.y, r, 0, 7); c.fill();
    }
    c.restore();
    // aro dourado por cima: a bola passa por baixo da borda
    c.save();
    c.globalAlpha = 0.55;
    c.strokeStyle = "#c9a227"; c.lineWidth = 2;
    c.beginPath(); c.arc(a.px, a.py, a.pr - 1, 0, 7); c.stroke();
    // sombra interna na parede do fundo do copo
    const g = c.createRadialGradient(a.px, a.py, a.pr * 0.45, a.px, a.py, a.pr);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, "rgba(0,0,0," + (0.35 * st.depth).toFixed(3) + ")");
    c.fillStyle = g;
    c.beginPath(); c.arc(a.px, a.py, a.pr - 1, 0, 7); c.fill();
    c.restore();
  }
}

/* Física determinística em passo fixo (replay igual nos dois aparelhos). */
const PHYS = { friction: 92, stop: 6, ballRest: 0.96, railRest: 0.86, maxSpeed: 1580 };
function stepPhysics(balls, dt, events) {
  const sub = 4, h = dt / sub;
  for (let s = 0; s < sub; s++) {
    for (const b of balls) {
      if (b.pocketed) continue;
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > 0) {
        if (b.spin && (b.spin.fx || b.spin.fy)) {
          b.vx += b.spin.fx * h; b.vy += b.spin.fy * h;
          const decay = Math.exp(-2.6 * h);
          b.spin.fx *= decay; b.spin.fy *= decay;
          if (Math.hypot(b.spin.fx, b.spin.fy) < 4) { b.spin.fx = 0; b.spin.fy = 0; }
        }
        const ns = Math.max(0, sp - PHYS.friction * h);
        if (ns < PHYS.stop && !(b.spin && (b.spin.fx || b.spin.fy))) { b.vx = 0; b.vy = 0; }
        else { b.vx *= ns / sp; b.vy *= ns / sp; }
        b.x += b.vx * h; b.y += b.vy * h;
        updateBallOrientation(b, h); // gira a esfera conforme a velocidade
      } else if (b.visualSpin) {
        updateBallOrientation(b, h); // branca ainda girando no lugar (efeito)
      }
      // caçapas: só cai se entrar de verdade
      for (let pi = 0; pi < POCKETS.length; pi++) {
        const p = POCKETS[pi];
        const d = Math.hypot(b.x - p.x, b.y - p.y);
        if (d < p.r - 3) {
          // guarda posição/velocidade de entrada p/ animação da queda
          if (events) events.push({ type: "pocket", n: b.n, speed: sp, pocket: pi, x: b.x, y: b.y, vx: b.vx, vy: b.vy });
          b.pocketed = true; b.vx = 0; b.vy = 0;
          break;
        }
      }
      if (b.pocketed) continue;
      // tabelas (com boca das caçapas liberada perto dos cantos/meio)
      const nearPocketX = Math.abs(b.x - TW / 2) < 30;
      if (b.x < PX0 + BALL_R && b.y > PY0 + 24 && b.y < PY1 - 24) {
        b.x = PX0 + BALL_R;
        if (b.vx < 0) { if (events) events.push({ type: "rail", n: b.n, strength: -b.vx }); b.vx = -b.vx * PHYS.railRest; applySideSpin(b, 0, 1); }
      } else if (b.x > PX1 - BALL_R && b.y > PY0 + 24 && b.y < PY1 - 24) {
        b.x = PX1 - BALL_R;
        if (b.vx > 0) { if (events) events.push({ type: "rail", n: b.n, strength: b.vx }); b.vx = -b.vx * PHYS.railRest; applySideSpin(b, 0, -1); }
      }
      if (b.y < PY0 + BALL_R && b.x > PX0 + 24 && b.x < PX1 - 24 && !nearPocketX) {
        b.y = PY0 + BALL_R;
        if (b.vy < 0) { if (events) events.push({ type: "rail", n: b.n, strength: -b.vy }); b.vy = -b.vy * PHYS.railRest; applySideSpin(b, 1, 0); }
      } else if (b.y > PY1 - BALL_R && b.x > PX0 + 24 && b.x < PX1 - 24 && !nearPocketX) {
        b.y = PY1 - BALL_R;
        if (b.vy > 0) { if (events) events.push({ type: "rail", n: b.n, strength: b.vy }); b.vy = -b.vy * PHYS.railRest; applySideSpin(b, -1, 0); }
      }
      // contenção final: nenhuma bola escapa nem congela na tabela
      b.x = clamp(b.x, PX0 - 6, PX1 + 6);
      b.y = clamp(b.y, PY0 - 6, PY1 + 6);
      if ((b.x <= PX0 - 6 || b.x >= PX1 + 6) && Math.abs(b.vx) > 0) b.vx = -b.vx * PHYS.railRest;
      if ((b.y <= PY0 - 6 || b.y >= PY1 + 6) && Math.abs(b.vy) > 0) b.vy = -b.vy * PHYS.railRest;
    }
    // colisões bola-bola
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i]; if (a.pocketed) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j]; if (b.pocketed) continue;
        let dx = b.x - a.x, dy = b.y - a.y;
        const d2 = dx * dx + dy * dy, min = BALL_R * 2;
        if (d2 >= min * min || d2 === 0) continue;
        const d = Math.sqrt(d2); dx /= d; dy /= d;
        const overlap = (min - d) / 2;
        a.x -= dx * overlap; a.y -= dy * overlap;
        b.x += dx * overlap; b.y += dy * overlap;
        const rvn = (b.vx - a.vx) * dx + (b.vy - a.vy) * dy;
        if (rvn < 0) {
          const imp = -(1 + PHYS.ballRest) / 2 * rvn;
          a.vx -= imp * dx; a.vy -= imp * dy;
          b.vx += imp * dx; b.vy += imp * dy;
          if (events) events.push({ type: "hit", a: a.n, b: b.n, strength: Math.abs(rvn) });
          // efeito (follow/draw) entra depois do primeiro contato da branca
          if (a.n === 0 && a.pendingSpin) { a.spin = a.pendingSpin; a.pendingSpin = null; }
          if (b.n === 0 && b.pendingSpin) { b.spin = b.pendingSpin; b.pendingSpin = null; }
        }
      }
    }
  }
}
function applySideSpin(b, tx, ty) {
  if (b.n !== 0 || !b.sideSpin) return;
  b.vx += tx * b.sideSpin * 130;
  b.vy += ty * b.sideSpin * 130;
  b.sideSpin *= 0.45;
  if (Math.abs(b.sideSpin) < 0.04) b.sideSpin = 0;
}
const ballsMoving = (balls) => balls.some((b) => !b.pocketed && (b.vx !== 0 || b.vy !== 0));

/* ---------------- Estado do jogo e regras ---------------- */
const G = {
  mode: null,            // "train" | "multi"
  players: [],           // [{name, cueId, isAI}]
  local: 0,              // índice da jogadora local
  balls: [],
  current: 0,
  groups: [null, null],  // "solids" | "stripes" | null (mesa aberta)
  ballInHand: false,
  placing: false,
  phase: "idle",         // idle | aiming | rolling | over | waiting
  aim: 0,
  spin: { x: 0, y: 0 },  // x = lateral, y = follow(+) / draw(-)
  power: 0,
  pull: 0,               // puxada do taco (desktop)
  session: [0, 0],
  breaker: 0,
  winner: null,
  shotInfo: null,
  paidWin: false,
};
const cueBall = () => G.balls.find((b) => b.n === 0);
const myTurn = () => G.phase === "aiming" && G.current === G.local && !G.winner;
const remaining = (group) => G.balls.filter((b) => !b.pocketed && groupOf(b.n) === group).length;

function newMatch(breaker) {
  pocketAnims.length = 0;
  G.balls = rackBalls();
  G.current = breaker;
  G.groups = [null, null];
  G.ballInHand = false; G.placing = false;
  G.winner = null; G.paidWin = false;
  G.aim = 0; G.spin = { x: 0, y: 0 }; G.power = 0; G.pull = 0;
  G.phase = "aiming";
  hideOverlay();
  renderGameUI();
}
function serializeState() {
  return {
    balls: G.balls.map((b) => ({ n: b.n, x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, p: b.pocketed ? 1 : 0 })),
    current: G.current, groups: G.groups, ballInHand: G.ballInHand,
    winner: G.winner, session: G.session, breaker: G.breaker,
  };
}
function applyState(s) {
  const byN = {};
  for (const sb of s.balls) byN[sb.n] = sb;
  for (const b of G.balls) {
    const sb = byN[b.n];
    if (sb) { b.x = sb.x; b.y = sb.y; b.pocketed = !!sb.p; }
    b.vx = 0; b.vy = 0; b.spin = null; b.pendingSpin = null; b.sideSpin = 0; b.visualSpin = null;
  }
  G.current = s.current; G.groups = s.groups; G.ballInHand = !!s.ballInHand;
  G.winner = s.winner; G.session = s.session; G.breaker = s.breaker;
  G.placing = G.ballInHand && G.current === G.local && !G.winner;
}

function groupLabel(i) {
  if (G.winner) return "";
  if (!G.groups[i]) return "mesa aberta";
  const left = remaining(G.groups[i]);
  if (left === 0) return "na bola 8 🎱";
  return (G.groups[i] === "solids" ? "lisas" : "listradas") + " · faltam " + left;
}
function renderGameUI() {
  for (let i = 0; i < 2; i++) {
    const card = $("card-p" + i), pl = G.players[i];
    if (!pl) { card.innerHTML = ""; continue; }
    card.classList.toggle("active", G.current === i && !G.winner);
    card.innerHTML = '<span class="pc-name">' + pl.name + (i === G.local && G.mode === "multi" ? " (você)" : "") + "</span>" +
      '<span class="pc-group">' + groupLabel(i) + "</span>" +
      '<span class="pc-cue">taco ' + cueById(pl.cueId).name + "</span>";
    const tray = $("tray-p" + i);
    tray.className = "tray" + (i === 1 ? " right" : "");
    const mine = G.groups[i]
      ? G.balls.filter((b) => b.pocketed && groupOf(b.n) === G.groups[i])
      : G.balls.filter((b) => b.pocketed && b.n !== 0 && b.n !== 8);
    tray.innerHTML = (G.groups[i] ? mine : []).map((b) =>
      '<span class="tray-ball" style="background:' + (b.n > 8 ? "linear-gradient(180deg,#fff 22%," + BALL_COLORS[b.n] + " 22%," + BALL_COLORS[b.n] + " 78%,#fff 78%)" : BALL_COLORS[b.n]) + '"><span>' + b.n + "</span></span>").join("");
  }
  const banner = $("turn-banner");
  if (G.winner !== null && G.winner !== undefined) {
    banner.textContent = G.players[G.winner].name + " venceu! 🏆";
  } else if (G.placing) {
    banner.textContent = "Bola na mão: toque para posicionar a branca";
  } else if (G.phase === "rolling") {
    banner.textContent = "…";
  } else if (G.current === G.local) {
    banner.textContent = G.ballInHand ? "Sua vez · bola na mão" : "Sua vez 💕";
  } else {
    banner.textContent = "Vez de " + G.players[G.current].name;
  }
  $("session-score").textContent = G.players.length === 2
    ? G.players[0].name + " " + G.session[0] + " × " + G.session[1] + " " + G.players[1].name : "";
  $("power-wrap").classList.toggle("hidden", !(IS_TOUCH && G.mode));
  updatePowerUI();
}
function updatePowerUI() {
  const pct = Math.round(G.power * 100);
  $("power-pct").textContent = pct + "%";
  $("power-indicator").style.top = "calc(" + (4 + G.power * 82) + "% )";
}
function showOverlay(title, text, mainLabel, code) {
  $("overlay-title").textContent = title;
  $("overlay-text").innerHTML = text;
  const codeEl = $("overlay-code");
  if (code) { codeEl.textContent = code; codeEl.classList.remove("hidden"); }
  else codeEl.classList.add("hidden");
  const main = $("btn-overlay-main");
  if (mainLabel) { main.textContent = mainLabel; main.classList.remove("hidden"); }
  else main.classList.add("hidden");
  $("overlay").classList.remove("hidden");
}
function hideOverlay() { $("overlay").classList.add("hidden"); }

function payWinIfMine() {
  if (G.paidWin || G.winner !== G.local) return;
  G.paidWin = true;
  const p = myProfile();
  p.coins += 75; p.wins += 1; progressChanged(); renderMenu();
}
function recordLossIfMine() {
  if (G.paidWin || G.winner === null || G.winner === G.local) return;
  G.paidWin = true;
  myProfile().losses += 1; progressChanged(); renderMenu();
}
function finishMatch(winner, reason) {
  G.winner = winner;
  G.phase = "over";
  G.session[winner] += 1;
  payWinIfMine(); recordLossIfMine();
  renderGameUI();
  const iWon = winner === G.local;
  showOverlay(iWon ? "Você venceu! 🏆" : G.players[winner].name + " venceu",
    reason + (iWon ? "<br>+75 moedas 🪙" : ""), "Revanche 💕");
}

/* Resolve a tacada depois que as bolas param. Retorna descrição p/ sincronizar. */
function resolveShot(info) {
  const shooter = info.shooter, other = 1 - shooter;
  const pocketed = info.pocketed.filter((n) => n !== 0);
  const scratch = info.pocketed.includes(0);
  const eightDown = pocketed.includes(8);
  const myGroup = G.groups[shooter];
  const clearedBefore = myGroup && remaining(myGroup) + pocketed.filter((n) => groupOf(n) === myGroup).length === 0;
  let foul = null;
  if (scratch) foul = "A branca caiu!";
  else if (!info.firstContact) foul = "Não tocou em nenhuma bola.";
  else if (myGroup && !clearedBefore && groupOf(info.firstContact) !== myGroup)
    foul = "Tocou primeiro na bola errada.";
  else if (!myGroup && info.firstContact === 8)
    foul = "Tocou na bola 8 com a mesa aberta.";
  else if (myGroup && clearedBefore && info.firstContact !== 8)
    foul = "Era para tocar na bola 8.";
  else if (!pocketed.length && !info.railAfter) foul = "Nenhuma bola na tabela depois do contato.";

  if (eightDown) {
    const legal = myGroup && clearedBefore && !foul;
    if (legal) finishMatch(shooter, G.players[shooter].name + " encaçapou a bola 8 e fechou a partida!");
    else finishMatch(other, G.players[shooter].name + " encaçapou a bola 8 fora de hora.");
    return;
  }
  // atribuição de grupos (mesa aberta, depois da saída vale também)
  if (!G.groups[0] && !foul) {
    const first = pocketed.find((n) => n !== 8);
    if (first) {
      G.groups[shooter] = groupOf(first);
      G.groups[other] = G.groups[shooter] === "solids" ? "stripes" : "solids";
    }
  }
  const pottedMine = pocketed.some((n) => !myGroup || groupOf(n) === myGroup);
  if (foul) {
    G.current = other;
    G.ballInHand = true;
    toast("Falta! " + foul + " Bola na mão para " + G.players[other].name + ".");
    const cb = cueBall();
    if (cb.pocketed) { cb.pocketed = false; cb.x = PX0 + (PX1 - PX0) * 0.25; cb.y = TH / 2; cb.vx = 0; cb.vy = 0; }
  } else if (pottedMine) {
    G.current = shooter;
    G.ballInHand = false;
  } else {
    G.current = other;
    G.ballInHand = false;
  }
  G.phase = "aiming";
  G.placing = G.ballInHand && G.current === G.local;
  G.spin = { x: 0, y: 0 }; updateSpinDot();
  renderGameUI();
  maybeAITurn();
}

/* ---------------- Tacada e animação ---------------- */
let rafId = null, lastTs = 0, simAcc = 0;
function shoot(angle, power, spin, shooterIdx) {
  const cb = cueBall();
  const cue = cueById(G.players[shooterIdx].cueId);
  const força = 0.82 + cue.stats[0] / 100 * 0.38;
  const controle = 0.75 + cue.stats[3] / 400;
  const curved = Math.pow(clamp(power, 0, 1), 1 / controle);
  const speed = 260 + curved * (PHYS.maxSpeed * força - 260);
  cb.vx = Math.cos(angle) * speed;
  cb.vy = Math.sin(angle) * speed;
  const efeito = (0.5 + cue.stats[2] / 100) * 620;
  cb.pendingSpin = { fx: Math.cos(angle) * spin.y * efeito, fy: Math.sin(angle) * spin.y * efeito };
  cb.sideSpin = spin.x;
  // giro visual da branca: follow (+) acelera o rolamento, draw (−) faz as
  // marcações girarem pra trás mesmo andando pra frente, lateral gira no eixo vertical
  const baseSpin = speed / BALL_R;
  cb.visualSpin = {
    x: -Math.sin(angle) * spin.y * baseSpin * 0.85,
    y: Math.cos(angle) * spin.y * baseSpin * 0.85,
    z: spin.x * baseSpin * 0.5,
  };
  G.shotInfo = { shooter: shooterIdx, firstContact: null, railAfter: false, pocketed: [] };
  G.phase = "rolling";
  G.power = 0; G.pull = 0; updatePowerUI();
  AudioFX.cueHit(power);
  renderGameUI();
}
function animate(ts) {
  rafId = requestAnimationFrame(animate);
  const dt = Math.min(0.05, lastTs ? (ts - lastTs) / 1000 : 0.016);
  lastTs = ts;
  updatePocketAnims(ts / 1000, dt); // queda nas caçapas, sem travar o jogo
  if (G.phase === "rolling") {
    simAcc += dt;
    const step = 1 / 120;
    let guard = 0;
    while (simAcc >= step && guard++ < 12) {
      const events = [];
      stepPhysics(G.balls, step, events);
      simAcc -= step;
      for (const ev of events) {
        if (ev.type === "hit") {
          AudioFX.ballHit(ev.strength / 900);
          if (G.shotInfo && !G.shotInfo.firstContact) {
            if (ev.a === 0) G.shotInfo.firstContact = ev.b;
            else if (ev.b === 0) G.shotInfo.firstContact = ev.a;
          }
        } else if (ev.type === "rail") {
          AudioFX.cushion(ev.strength / 900);
          if (G.shotInfo && G.shotInfo.firstContact) G.shotInfo.railAfter = true;
        } else if (ev.type === "pocket") {
          spawnPocketAnim(ev, ts / 1000); // mesmo relógio do updatePocketAnims
          if (G.shotInfo) G.shotInfo.pocketed.push(ev.n);
        }
      }
      if (!ballsMoving(G.balls)) break;
    }
    if (!ballsMoving(G.balls)) {
      simAcc = 0;
      const info = G.shotInfo; G.shotInfo = null;
      if (info) {
        resolveShot(info);
        if (G.mode === "multi" && info.shooter === G.local) sendFinalState();
      }
    }
  }
  draw();
}
function startLoop() { if (!rafId) { lastTs = 0; rafId = requestAnimationFrame(animate); } }
function stopLoop() { if (rafId) cancelAnimationFrame(rafId); rafId = null; }

function aimAssist() {
  const cb = cueBall();
  if (!cb || cb.pocketed) return null;
  const dx = Math.cos(G.aim), dy = Math.sin(G.aim);
  let best = null;
  for (const b of G.balls) {
    if (b.n === 0 || b.pocketed) continue;
    const rx = b.x - cb.x, ry = b.y - cb.y;
    const proj = rx * dx + ry * dy;
    if (proj <= 0) continue;
    const perp2 = rx * rx + ry * ry - proj * proj, rr = BALL_R * 2;
    if (perp2 >= rr * rr) continue;
    const t = proj - Math.sqrt(rr * rr - perp2);
    if (!best || t < best.t) best = { t, ball: b, gx: cb.x + dx * t, gy: cb.y + dy * t };
  }
  let wallT = 1400;
  if (dx > 0.001) wallT = Math.min(wallT, (PX1 - BALL_R - cb.x) / dx);
  if (dx < -0.001) wallT = Math.min(wallT, (PX0 + BALL_R - cb.x) / dx);
  if (dy > 0.001) wallT = Math.min(wallT, (PY1 - BALL_R - cb.y) / dy);
  if (dy < -0.001) wallT = Math.min(wallT, (PY0 + BALL_R - cb.y) / dy);
  return { cb, dx, dy, hit: best, wallT };
}
function draw() {
  CTX.drawImage(tableSprite, 0, 0);
  const showAim = (G.phase === "aiming") && (G.current === G.local || (G.mode === "train" && G.players[G.current].isAI));
  if (showAim && !G.placing) {
    const a = aimAssist();
    if (a) {
      const cue = cueById(G.players[G.current].cueId);
      const assistLen = 0.45 + cue.stats[1] / 100 * 0.75;
      CTX.save();
      CTX.strokeStyle = "rgba(255,255,255,.85)"; CTX.lineWidth = 2; CTX.setLineDash([7, 7]);
      CTX.beginPath(); CTX.moveTo(a.cb.x, a.cb.y);
      if (a.hit) CTX.lineTo(a.hit.gx, a.hit.gy);
      else CTX.lineTo(a.cb.x + a.dx * a.wallT * assistLen, a.cb.y + a.dy * a.wallT * assistLen);
      CTX.stroke(); CTX.setLineDash([]);
      if (a.hit) {
        CTX.strokeStyle = "rgba(255,255,255,.9)";
        CTX.beginPath(); CTX.arc(a.hit.gx, a.hit.gy, BALL_R, 0, 7); CTX.stroke();
        let tx = a.hit.ball.x - a.hit.gx, ty = a.hit.ball.y - a.hit.gy;
        const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
        CTX.strokeStyle = "rgba(255,235,59,.95)"; CTX.lineWidth = 2.4;
        CTX.beginPath(); CTX.moveTo(a.hit.ball.x, a.hit.ball.y);
        CTX.lineTo(a.hit.ball.x + tx * 92 * assistLen, a.hit.ball.y + ty * 92 * assistLen); CTX.stroke();
      }
      CTX.restore();
      drawGameCue(a.cb, cue);
    }
  }
  for (const b of G.balls) if (!b.pocketed && b.n !== 0) drawBall(CTX, b);
  const cb = cueBall();
  if (cb && !cb.pocketed) drawBall(CTX, cb);
  drawPocketAnims(CTX); // queda POR CIMA de tudo: nada pode esconder a bola caindo
  if (G.placing && cb) {
    CTX.save();
    CTX.strokeStyle = "rgba(255,235,59,.95)"; CTX.lineWidth = 2.4; CTX.setLineDash([5, 5]);
    CTX.beginPath(); CTX.arc(cb.x, cb.y, BALL_R + 7, 0, 7); CTX.stroke();
    CTX.restore();
  }
}
function drawGameCue(cb, cue) {
  const pullBack = 26 + G.pull * 130 + (IS_TOUCH ? G.power * 70 : 0);
  const len = 430;
  CTX.save();
  CTX.translate(cb.x, cb.y);
  CTX.rotate(G.aim);
  // ponta fina (à direita no desenho) apontando para a branca
  CTX.save(); CTX.translate(4, 7); CTX.globalAlpha = 0.25;
  drawCueArt(CTX, cue, -pullBack - len, 0, len, 15);
  CTX.restore();
  drawCueArt(CTX, cue, -pullBack - len, 0, len, 15);
  CTX.restore();
}

/* ---------------- Controles ---------------- */
function canvasPoint(clientX, clientY) {
  const s = toStage(clientX, clientY);
  const wrap = $("canvas-wrap");
  // posição do canvas dentro do palco (layout fixo, sem depender de rotação)
  let ox = 0, oy = 0, el = CV;
  while (el && el !== stage) { ox += el.offsetLeft; oy += el.offsetTop; el = el.offsetParent; }
  void wrap;
  return { x: s.x - ox, y: s.y - oy };
}
function aimAtPoint(pt) {
  const cb = cueBall();
  if (!cb) return;
  const dx = pt.x - cb.x, dy = pt.y - cb.y;
  if (Math.hypot(dx, dy) > 12) G.aim = Math.atan2(dy, dx);
}
// Mira no celular é RELATIVA: tocar na tela NÃO muda a mira (nada de pular
// pra direção do toque). Só o MOVIMENTO do dedo gira o taco, como se ela
// estivesse girando o dedo ao redor da bola branca: vale a componente do
// arrasto perpendicular ao raio bola->dedo, dividida por uma alavanca
// limitada (300–480px) pra sensibilidade ser parecida tocando perto ou
// longe da branca — arrasto curto = ajuste fino, arrasto longo = giro
// grande, e levantar/tocar de novo continua de onde a mira estava.
function aimDeltaFromDrag(prevPt, pt, cb) {
  const rx = prevPt.x - cb.x, ry = prevPt.y - cb.y;
  const r = Math.hypot(rx, ry);
  if (r < 1) return 0;
  const dx = pt.x - prevPt.x, dy = pt.y - prevPt.y;
  const tangential = (rx * dy - ry * dx) / r; // movimento "ao redor" da branca
  return tangential / clamp(r, 300, 480);
}
function placeCueBall(pt) {
  const cb = cueBall();
  const nx = clamp(pt.x, PX0 + BALL_R, PX1 - BALL_R);
  const ny = clamp(pt.y, PY0 + BALL_R, PY1 - BALL_R);
  const blocked = G.balls.some((b) => b.n !== 0 && !b.pocketed && Math.hypot(b.x - nx, b.y - ny) < BALL_R * 2.05);
  const inPocket = POCKETS.some((p) => Math.hypot(p.x - nx, p.y - ny) < p.r);
  if (!blocked && !inPocket) { cb.x = nx; cb.y = ny; cb.pocketed = false; }
}
function confirmPlacement() {
  if (!G.placing) return;
  G.placing = false;
  renderGameUI();
}

let dragMode = null; // "aim" | "power" | "pull" | "place" | "spin"
let dragStart = null;
let dragLast = null;      // último ponto do dedo (mira relativa no celular)
let dragPointerId = null; // dedo que está mirando (ignora outros toques)

// Força da puxada no computador, a partir do DESLOCAMENTO do mouse desde o
// clique (não da posição absoluta): clicar em qualquer lugar da tela e
// arrastar para trás (contra a mira) ou para baixo carrega a tacada.
// Arrastar de volta até perto do ponto inicial zera a força (cancelar).
function pullPower(start, pt, aim) {
  const dx = pt.x - start.x, dy = pt.y - start.y;
  const back = -(dx * Math.cos(aim) + dy * Math.sin(aim)); // contra a mira
  const dist = Math.max(back, dy); // puxar pra trás OU arrastar pra baixo
  return clamp((dist - 6) / 234, 0, 1); // ~240px de arrasto = força máxima
}

stage.addEventListener("pointerdown", (e) => {
  AudioFX.ensure();
  if ($("screen-game").classList.contains("hidden")) return;
  if (e.target.closest("button, input, #overlay, #emoji-row")) return;
  const touch = e.pointerType === "touch";
  if (e.target.closest("#spin-ball")) { dragMode = "spin"; dragPointerId = e.pointerId; setSpinFromEvent(e); return; }
  if (!myTurn()) return;
  const pt = canvasPoint(e.clientX, e.clientY);
  if (G.placing) { dragMode = "place"; dragPointerId = e.pointerId; placeCueBall(pt); return; }
  if (e.target.closest("#power-bar")) {
    if (!touch && !IS_TOUCH) return;
    dragMode = "power"; dragPointerId = e.pointerId; setPowerFromEvent(e); return;
  }
  try { stage.setPointerCapture(e.pointerId); } catch (err) { /* sem captura, segue normal */ }
  if (touch) {
    // Celular: tocar NÃO muda a mira; só arrastar gira, a partir de onde
    // ela já estava (ver aimDeltaFromDrag). Segundo dedo na mesa é
    // ignorado pra mira não pular; na barra de força ele assume a tacada.
    if (dragMode === "aim") return;
    dragMode = "aim"; dragLast = pt; dragPointerId = e.pointerId;
  } else {
    // Computador: clicar em QUALQUER lugar e arrastar puxa o taco.
    // A mira fica travada onde estava (o clique não muda a mira).
    dragMode = "pull";
    dragPointerId = e.pointerId;
    dragStart = { pt, aim: G.aim };
    G.pull = 0; G.power = 0; updatePowerUI();
    e.preventDefault();
  }
});
stage.addEventListener("pointermove", (e) => {
  if ($("screen-game").classList.contains("hidden")) return;
  if (!dragMode) {
    if (e.pointerType !== "touch" && myTurn() && !G.placing && !e.target.closest("button, #overlay")) {
      aimAtPoint(canvasPoint(e.clientX, e.clientY));
    }
    return;
  }
  if (e.pointerId !== dragPointerId) return; // outro dedo/mouse não interfere
  const pt = canvasPoint(e.clientX, e.clientY);
  if (dragMode === "aim") {
    const cb = cueBall();
    if (cb && dragLast) G.aim += aimDeltaFromDrag(dragLast, pt, cb);
    dragLast = pt;
  }
  else if (dragMode === "place") placeCueBall(pt);
  else if (dragMode === "power") setPowerFromEvent(e);
  else if (dragMode === "spin") setSpinFromEvent(e);
  else if (dragMode === "pull" && dragStart) {
    G.pull = pullPower(dragStart.pt, pt, dragStart.aim);
    G.power = G.pull;
    updatePowerUI();
  }
});
function endDrag(e, cancelled) {
  if (!dragMode) return;
  if (e.pointerId !== dragPointerId) return; // soltar outro dedo não encerra
  const mode = dragMode;
  dragMode = null; dragStart = null; dragLast = null; dragPointerId = null;
  if (cancelled) { G.power = 0; G.pull = 0; updatePowerUI(); return; }
  if (mode === "place") { confirmPlacement(); return; }
  if (!myTurn()) { G.power = 0; G.pull = 0; updatePowerUI(); return; }
  if ((mode === "power" || mode === "pull") && G.power > 0.035) {
    const shot = { angle: G.aim, power: G.power, spin: { x: G.spin.x, y: G.spin.y } };
    if (G.mode === "multi") sendShot(shot);
    shoot(shot.angle, shot.power, shot.spin, G.local);
  } else {
    G.power = 0; G.pull = 0; updatePowerUI();
  }
  void e;
}
stage.addEventListener("pointerup", (e) => endDrag(e, false));
stage.addEventListener("pointercancel", (e) => endDrag(e, true));
stage.addEventListener("contextmenu", (e) => { if (!$("screen-game").classList.contains("hidden")) e.preventDefault(); });

function setPowerFromEvent(e) {
  const bar = $("power-bar");
  const s = toStage(e.clientX, e.clientY);
  let oy = 0, el = bar;
  while (el && el !== stage) { oy += el.offsetTop; el = el.offsetParent; }
  G.power = clamp((s.y - oy) / bar.offsetHeight, 0, 1);
  updatePowerUI();
}
function setSpinFromEvent(e) {
  if (!myTurn() && G.phase !== "aiming") return;
  const ball = $("spin-ball");
  const s = toStage(e.clientX, e.clientY);
  let ox = 0, oy = 0, el = ball;
  while (el && el !== stage) { ox += el.offsetLeft; oy += el.offsetTop; el = el.offsetParent; }
  const cx = ox + ball.offsetWidth / 2, cy = oy + ball.offsetHeight / 2;
  let dx = (s.x - cx) / (ball.offsetWidth / 2), dy = (s.y - cy) / (ball.offsetHeight / 2);
  const m = Math.hypot(dx, dy);
  if (m > 0.82) { dx *= 0.82 / m; dy *= 0.82 / m; }
  G.spin = { x: dx, y: -dy };
  updateSpinDot();
}
function updateSpinDot() {
  const dot = $("spin-dot");
  dot.style.left = (50 + G.spin.x * 38) + "%";
  dot.style.top = (50 - G.spin.y * 38) + "%";
}
window.addEventListener("keydown", (e) => {
  if ($("screen-game").classList.contains("hidden") || !myTurn() || G.placing || dragMode === "pull") return;
  const step = e.shiftKey ? 0.0012 : 0.006;
  if (e.key === "ArrowLeft") { G.aim -= step; e.preventDefault(); }
  else if (e.key === "ArrowRight") { G.aim += step; e.preventDefault(); }
});
stage.addEventListener("wheel", (e) => {
  if ($("screen-game").classList.contains("hidden") || !myTurn() || G.placing || dragMode === "pull") return;
  G.aim += (e.deltaY > 0 ? 1 : -1) * 0.0035;
  e.preventDefault();
}, { passive: false });

/* ---------------- Computador (treino) ---------------- */
function aiChooseShot() {
  const cb = cueBall();
  const group = G.groups[1];
  let targets = G.balls.filter((b) => !b.pocketed && b.n !== 0 && b.n !== 8 && (!group || groupOf(b.n) === group));
  if (group && remaining(group) === 0) targets = G.balls.filter((b) => b.n === 8 && !b.pocketed);
  if (!targets.length) targets = G.balls.filter((b) => !b.pocketed && b.n !== 0);
  let best = null;
  for (const b of targets) {
    for (const p of POCKETS) {
      let tx = p.x - b.x, ty = p.y - b.y;
      const tl = Math.hypot(tx, ty); tx /= tl; ty /= tl;
      const gx = b.x - tx * BALL_R * 2, gy = b.y - ty * BALL_R * 2;
      const distCB = Math.hypot(gx - cb.x, gy - cb.y);
      const cut = Math.abs(Math.atan2(gy - cb.y, gx - cb.x) - Math.atan2(ty, tx));
      const score = distCB + tl * 0.7 + cut * 260;
      if (!best || score < best.score) best = { score, angle: Math.atan2(gy - cb.y, gx - cb.x), dist: distCB + tl };
    }
  }
  const err = (Math.random() - 0.5) * 0.028;
  return { angle: best.angle + err, power: clamp(0.32 + best.dist / 1500, 0.35, 0.88), spin: { x: 0, y: (Math.random() - 0.5) * 0.3 } };
}
let aiTimer = null;
function maybeAITurn() {
  if (G.mode !== "train" || G.winner || G.phase !== "aiming") return;
  if (!G.players[G.current] || !G.players[G.current].isAI) return;
  clearTimeout(aiTimer);
  aiTimer = setTimeout(() => {
    if (G.mode !== "train" || G.winner || G.phase !== "aiming" || !G.players[G.current].isAI) return;
    if (G.ballInHand) {
      const cb = cueBall();
      cb.pocketed = false;
      cb.x = PX0 + (PX1 - PX0) * 0.3; cb.y = TH / 2;
      G.ballInHand = false;
    }
    const shot = aiChooseShot();
    G.aim = shot.angle;
    setTimeout(() => {
      if (G.mode === "train" && G.phase === "aiming" && G.players[G.current].isAI) {
        shoot(shot.angle, shot.power, shot.spin, G.current);
      }
    }, 650);
  }, 800);
}
function startTraining() {
  closePeer();
  G.mode = "train";
  G.local = 0;
  G.players = [
    { name: me, cueId: myProfile().cue, isAI: false },
    { name: "Computador", cueId: "girassol", isAI: true },
  ];
  G.session = [0, 0]; G.breaker = 0;
  showScreen("game");
  newMatch(0);
  startLoop();
}
$("btn-train").addEventListener("click", startTraining);

/* ---------------- Multiplayer (PeerJS / WebRTC) ---------------- */
let peer = null, conn = null, isHost = false, roomCode = null, guestReady = false;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const makeCode = () => Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
const peerIdFor = (code) => "nuquinha-" + code.toLowerCase();

function closePeer() {
  try { if (conn) conn.close(); } catch (e) {}
  try { if (peer) peer.destroy(); } catch (e) {}
  peer = null; conn = null; isHost = false; roomCode = null; guestReady = false;
}
function peerSend(msg) {
  if (conn && conn.open) { try { conn.send(msg); } catch (e) {} }
}
function sendShot(shot) {
  peerSend({ type: "shot", state: serializeState(), angle: shot.angle, power: shot.power, spin: shot.spin });
}
function sendFinalState() {
  peerSend({ type: "final", state: serializeState() });
}
function floatEmoji(emoji) {
  const box = $("emoji-float");
  const el = document.createElement("div");
  el.className = "float-emoji";
  el.textContent = emoji;
  el.style.left = (18 + Math.random() * 64) + "%";
  el.style.bottom = "30px";
  box.appendChild(el);
  setTimeout(() => el.remove(), 2300);
}
document.querySelectorAll("#emoji-row button").forEach((btn) => {
  btn.addEventListener("click", () => {
    floatEmoji(btn.dataset.emoji);
    if (G.mode === "multi") peerSend({ type: "emoji", emoji: btn.dataset.emoji });
  });
});

function setupMultiUI(localIdx, hostName, guestName, hostCue, guestCue) {
  G.mode = "multi";
  G.local = localIdx;
  G.players = [
    { name: hostName, cueId: hostCue, isAI: false },
    { name: guestName, cueId: guestCue, isAI: false },
  ];
  G.session = [0, 0]; G.breaker = 0;
  showScreen("game");
  newMatch(0);
  startLoop();
}
function handlePeerMessage(msg) {
  if (!msg || !msg.type) return;
  if (msg.type === "hello" && isHost) {
    guestReady = true;
    setupMultiUI(0, me, msg.name, myProfile().cue, msg.cueId);
    peerSend({ type: "start", hostName: me, hostCue: myProfile().cue, guestName: msg.name, guestCue: msg.cueId, state: serializeState() });
    toast(msg.name + " entrou na sala! 💕");
  } else if (msg.type === "start" && !isHost) {
    setupMultiUI(1, msg.hostName, msg.guestName, msg.hostCue, msg.guestCue);
    applyState(msg.state);
    G.phase = "aiming";
    renderGameUI();
    toast("Conectadas! Boa partida 💕");
  } else if (msg.type === "shot") {
    applyState(msg.state);
    G.phase = "aiming";
    G.aim = msg.angle;
    renderGameUI();
    setTimeout(() => shoot(msg.angle, msg.power, msg.spin, 1 - G.local), 120);
  } else if (msg.type === "final") {
    const wasOver = !!G.winner;
    applyState(msg.state);
    if (G.winner !== null && G.winner !== undefined) {
      G.phase = "over";
      payWinIfMine(); recordLossIfMine();
      if (!wasOver) {
        const iWon = G.winner === G.local;
        showOverlay(iWon ? "Você venceu! 🏆" : G.players[G.winner].name + " venceu",
          (iWon ? "+75 moedas 🪙" : "Na próxima você ganha, moza 💕"), "Revanche 💕");
      }
    } else {
      G.phase = "aiming";
    }
    renderGameUI();
  } else if (msg.type === "emoji") {
    floatEmoji(msg.emoji);
  } else if (msg.type === "rematch") {
    if (isHost) startRematch(true);
    else toast(G.players[0].name + " quer revanche!");
  } else if (msg.type === "rematch-start") {
    G.session = msg.session; G.breaker = msg.breaker;
    newMatch(msg.breaker);
    applyState(msg.state);
    G.phase = "aiming";
    renderGameUI();
  }
}
function wireConnection(c) {
  conn = c;
  c.on("data", handlePeerMessage);
  c.on("close", () => {
    if (G.mode === "multi" && !$("screen-game").classList.contains("hidden")) {
      showOverlay("Conexão encerrada", "A outra jogadora saiu da sala ou a conexão caiu.", null);
      G.phase = "over";
    }
  });
  c.on("error", () => toast("Ops, a conexão deu problema. Tentem de novo 💕"));
}
function createRoom() {
  if (typeof Peer === "undefined") { $("menu-status").textContent = "Não consegui carregar o multiplayer. Confira a internet e recarregue a página."; return; }
  closePeer();
  isHost = true;
  roomCode = makeCode();
  $("menu-status").textContent = "Criando sala…";
  peer = new Peer(peerIdFor(roomCode), { debug: 0 });
  peer.on("open", () => {
    G.mode = "multi"; G.local = 0;
    G.players = [{ name: me, cueId: myProfile().cue, isAI: false }, { name: "…", cueId: "macaxeira", isAI: false }];
    G.session = [0, 0]; G.breaker = 0;
    showScreen("game");
    newMatch(0);
    G.phase = "waiting";
    startLoop();
    showOverlay("Sala criada! 🎱",
      "Você recebe um código para passar para a sua mulher.<br>Manda esse código pra ela entrar:",
      "Copiar código", roomCode);
    $("menu-status").textContent = "";
  });
  peer.on("connection", (c) => {
    if (guestReady) { c.on("open", () => c.close()); return; }
    wireConnection(c);
  });
  peer.on("error", (err) => {
    if (err && err.type === "unavailable-id") { createRoom(); return; }
    $("menu-status").textContent = "Não consegui criar a sala agora. Confira a internet e tente de novo.";
    closePeer();
  });
}
function joinRoom(code) {
  if (typeof Peer === "undefined") { $("menu-status").textContent = "Não consegui carregar o multiplayer. Confira a internet e recarregue a página."; return; }
  code = (code || "").trim().toUpperCase();
  if (code.length !== 6) { $("menu-status").textContent = "O código tem 6 letras, confere aí 💕"; return; }
  closePeer();
  isHost = false; roomCode = code;
  $("menu-status").textContent = "Entrando na sala " + code + "…";
  peer = new Peer({ debug: 0 });
  peer.on("open", () => {
    const c = peer.connect(peerIdFor(code), { reliable: true });
    let opened = false;
    const timer = setTimeout(() => {
      if (!opened) {
        $("menu-status").textContent = "Não achei essa sala. Confere o código e se ela já criou a sala 💕";
        closePeer();
      }
    }, 12000);
    c.on("open", () => {
      opened = true; clearTimeout(timer);
      wireConnection(c);
      peerSend({ type: "hello", name: me, cueId: myProfile().cue });
      $("menu-status").textContent = "Conectando com a sua mulher…";
    });
    c.on("error", () => {
      if (!opened) { clearTimeout(timer); $("menu-status").textContent = "Não achei essa sala. Confere o código 💕"; }
    });
  });
  peer.on("error", (err) => {
    if (err && err.type === "peer-unavailable") {
      $("menu-status").textContent = "Não achei essa sala. Confere o código e se ela já criou a sala 💕";
    } else {
      $("menu-status").textContent = "Não consegui conectar agora. Confira a internet e tente de novo.";
    }
    closePeer();
  });
}
$("btn-create").addEventListener("click", createRoom);
$("btn-join").addEventListener("click", () => joinRoom($("join-code").value));
$("join-code").addEventListener("keydown", (e) => { if (e.key === "Enter" && !$("btn-join").disabled) joinRoom($("join-code").value); });

/* ---------------- Revanche, sair, início ---------------- */
function startRematch(notify) {
  G.breaker = 1 - G.breaker;
  newMatch(G.breaker);
  if (G.mode === "multi" && notify) {
    peerSend({ type: "rematch-start", session: G.session, breaker: G.breaker, state: serializeState() });
  }
  maybeAITurn();
}
$("btn-overlay-main").addEventListener("click", () => {
  if (G.phase === "waiting" && roomCode) {
    const link = location.origin + location.pathname + "?sala=" + roomCode;
    const text = "Amor, entra na nossa Nuquinha! Código da sala: " + roomCode + " · " + link;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast("Código copiado! Manda pra ela 💕"), () => toast("Código: " + roomCode));
    } else toast("Código: " + roomCode);
    return;
  }
  if (G.mode === "multi" && !isHost) {
    peerSend({ type: "rematch" });
    toast("Pedido de revanche enviado 💕");
    hideOverlay();
    return;
  }
  startRematch(true);
});
function exitToMenu() {
  clearTimeout(aiTimer);
  closePeer();
  G.mode = null; G.phase = "idle";
  stopLoop();
  hideOverlay();
  renderMenu();
  showScreen("menu");
}
$("btn-exit-game").addEventListener("click", exitToMenu);
$("btn-overlay-exit").addEventListener("click", exitToMenu);

/* ?sala=CODE pré-preenche a entrada */
(function init() {
  renderMenu();
  showScreen("menu");
  if (me) beginUnlock(me);
  const params = new URLSearchParams(location.search);
  const sala = params.get("sala");
  if (sala) {
    $("join-code").value = sala.toUpperCase().slice(0, 6);
    $("menu-status").textContent = me
      ? "Sala " + sala.toUpperCase() + " prontinha: é só tocar em “Entrar na sala” 💕"
      : "Toque no seu nome e depois em “Entrar na sala” 💕";
  }
  updateSpinDot();
})();
