/*
 * PaperCue · 研究者的會議小抄 — app logic
 *
 * Runs in two places with the same code:
 *   - claude.ai artifact: window.claude exists → AI via the viewer's Claude account ("sample"),
 *     data synced to the viewer's own account ("db" + "user"), export via "downloads".
 *   - any website (Netlify, GitHub Pages, localhost): AI via the user's own OpenRouter, OpenAI, Google Gemini, or Anthropic API key,
 *     data kept in this browser's localStorage only.
 *
 * Sections (search for the "/* ----------------" headers):
 *   local storage ......... talks (one per conference talk), save/load, key "podium.v1"
 *   sync .................. claude.ai only: data/users/<id>/profile, hist-<talk>, part-<doc>-<n>
 *   talks ................. switch / add / delete / export Markdown
 *   AI engine ............. claude.ai "sample" or direct API streaming (apiStream)
 *   retrieval ............. picks the paper passages that match a question (buildContext)
 *   prompts ............... translatePrompt, answerPrompt, LENGTH, POLITE  ← most edits happen here
 *   live flow ............. question → translation → answer
 *   rendering, microphone, import (PDF/Word/TXT), predicted questions, settings & wiring, boot
 */
(() => {
"use strict";
const $ = s => document.querySelector(s);
const LS = "podium.v1";
const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
const PDFW  = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
const MAMMOTH = "https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js";
const IN_VIEWER = !!(window.claude && typeof window.claude.use === "function");
const COARSE = window.matchMedia("(pointer: coarse)").matches;
const PHONE = () => window.matchMedia("(max-width: 899px)").matches;
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const HAS_GUM = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
const MIC_WORKS = (!!SR || HAS_GUM) && !IN_VIEWER;   // claude.ai frames refuse the microphone
document.body.classList.add(IN_VIEWER ? "mode-claude" : "mode-web");

const MODELS = {
  openrouter: { quick:"anthropic/claude-haiku-5.5", quality:"anthropic/claude-sonnet-5.5" },
  openai:     { quick:"gpt-5.6-luna",               quality:"gpt-5.6-terra" },
  gemini:     { quick:"gemini-3.5-flash-lite",      quality:"gemini-3.8-flash" },
  anthropic:  { quick:"claude-haiku-5-5",           quality:"claude-sonnet-5-5" }
};
const PROVIDERS = {
  openrouter: {
    name: "OpenRouter",
    placeholder: "sk-or-...",
    modelsUrl: "https://openrouter.ai/models",
    modelsLabel: "openrouter.ai/models",
    desc: [
      ["需要 OpenRouter 金鑰（在 ", { text:"openrouter.ai/keys", href:"https://openrouter.ai/keys" }, " 建立，先儲值，依用量計費）。可選 Claude、GPT、Gemini 等模型。金鑰只存在這台裝置的瀏覽器，直接送到 OpenRouter。"],
      ["未發表論文請避免使用名稱帶 ", { code:":free" }, " 的免費模型，部分供應商會保留或拿資料訓練；可在 OpenRouter 的 Settings › Privacy 關閉。"]
    ]
  },
  openai: {
    name: "OpenAI",
    placeholder: "sk-...",
    modelsUrl: "https://platform.openai.com/docs/models",
    modelsLabel: "platform.openai.com/docs/models",
    desc: [
      ["需要 OpenAI API 金鑰（在 ", { text:"platform.openai.com/api-keys", href:"https://platform.openai.com/api-keys" }, " 建立，需先儲值）。注意：ChatGPT Plus 訂閱不包含 API 額度，兩者分開計費。金鑰只存在這台裝置的瀏覽器，直接送到 OpenAI。"]
    ]
  },
  gemini: {
    name: "Google Gemini",
    placeholder: "AIza...",
    modelsUrl: "https://ai.google.dev/gemini-api/docs/models",
    modelsLabel: "ai.google.dev/gemini-api/docs/models",
    desc: [
      ["需要 Gemini API 金鑰（在 ", { text:"aistudio.google.com/apikey", href:"https://aistudio.google.com/apikey" }, " 建立，有免費額度）。注意：Gemini Advanced 訂閱不等於 API 金鑰。免費額度的內容可能被 Google 用來改進產品，未發表論文建議到 Google Cloud 開啟付費方案。"],
      ["金鑰只存在這台裝置的瀏覽器，直接送到 Google Gemini。"]
    ]
  },
  anthropic: {
    name: "Anthropic",
    placeholder: "sk-ant-...",
    modelsUrl: "https://docs.claude.com/en/docs/about-claude/models/overview",
    modelsLabel: "docs.claude.com（模型總覽）",
    desc: [
      ["需要你自己的 Anthropic API 金鑰（在 ", { text:"console.anthropic.com", href:"https://console.anthropic.com" }, " 建立，用量依 API 計費；Claude Pro 訂閱不包含 API 額度）。金鑰只存在這台裝置的瀏覽器，直接送到 Anthropic，不會上傳到其他地方。"]
    ]
  }
};
const isProvider = p => Object.prototype.hasOwnProperty.call(MODELS, p);
const isAnyDefault = (tier, val) => Object.values(MODELS).some(m => m[tier] === val);
const emptyKeys = () => ({ openrouter:"", openai:"", gemini:"", anthropic:"" });
const DEF = { audLang:"en-US", replyLang:"same", length:"short", speed:"quick", fontSize:18, autoTranslate:true, skipRefs:true,
  provider:"openrouter", modelQuick:MODELS.openrouter.quick, modelQuality:MODELS.openrouter.quality,
  micEngine:"browser", micDeviceId:"default", geminiLiveModel:"gemini-4-live-translate" };
let state = { talks:[], activeId:null, settings:{...DEF}, apiKeys:emptyKeys(), rememberKey:true, updatedAt:0 };
const S = () => state.settings;
const prov = () => (isProvider(S().provider) ? S().provider : "openrouter");
const curKey = () => (state.apiKeys && state.apiKeys[prov()]) || "";

/* ---------------- local storage: several talks, each with its own papers and Q&A record ---------------- */
function newTalk(o){ return Object.assign({ id:newId(), title:"", venue:"", date:"", notes:"", docs:[], predicted:[], history:[], created:Date.now() }, o || {}); }
const T = () => state.talks.find(t => t.id === state.activeId) || state.talks[0];
const talkOf = item => state.talks.find(t => t.id === item.talkId) || T();
function fixTalk(t){
  t.docs = t.docs || []; t.predicted = t.predicted || []; t.venue = t.venue || ""; t.date = t.date || ""; t.notes = t.notes || ""; t.title = t.title || "";
  t.history = (t.history || []).map(h => ({...h, talkId:t.id, status:"done", tStatus:"done", evidence: h.evidence || h.notes || ""}));
  return t;
}
function load(){
  try{
    const raw = localStorage.getItem(LS);
    if(raw){
      const s = JSON.parse(raw);
      const hadProvider = !!(s.settings && isProvider(s.settings.provider));
      const legacyKey = typeof s.apiKey === "string" ? s.apiKey.trim() : "";
      state = { ...state, ...s, settings:{ ...DEF, ...(s.settings || {}) }, apiKeys:{ ...emptyKeys(), ...(s.apiKeys || {}) } };
      if(legacyKey && !state.apiKeys.anthropic) state.apiKeys.anthropic = legacyKey;
      delete state.apiKey;
      if(!hadProvider){
        if(legacyKey){
          state.settings.provider = "anthropic";
          if(!s.settings || !s.settings.modelQuick) state.settings.modelQuick = MODELS.anthropic.quick;
          if(!s.settings || !s.settings.modelQuality) state.settings.modelQuality = MODELS.anthropic.quality;
        }else{
          state.settings.provider = "openrouter";
          if(!state.settings.modelQuick || isAnyDefault("quick", state.settings.modelQuick)) state.settings.modelQuick = MODELS.openrouter.quick;
          if(!state.settings.modelQuality || isAnyDefault("quality", state.settings.modelQuality)) state.settings.modelQuality = MODELS.openrouter.quality;
        }
      }
      if(!isProvider(state.settings.provider)) state.settings.provider = "openrouter";
    }
  }catch(e){}
  if(!Array.isArray(state.talks) || !state.talks.length){
    state.talks = [newTalk({ title:state.title || "", notes:state.notes || "", docs:state.docs || [], predicted:state.predicted || [], history:state.history || [] })];
  }
  ["title", "notes", "docs", "predicted", "history"].forEach(k => delete state[k]);
  state.talks.forEach(fixTalk);
  if(!state.uiv || state.uiv < 2){ state.settings.fontSize = window.matchMedia("(max-width: 640px)").matches ? 18 : 20; }
  if(!state.uiv || state.uiv < 3){ state.settings.length = "short"; state.uiv = 3; }
  if(!state.talks.some(t => t.id === state.activeId)) state.activeId = state.talks[0].id;
}
let saveWarned = false;
function saveLocal(){
  try{
    const apiKeys = state.rememberKey ? state.apiKeys : emptyKeys();
    localStorage.setItem(LS, JSON.stringify({...state, apiKeys}));
  }
  catch(e){ if(!saveWarned && !cloud.db){ saveWarned = true; toast("資料太大，無法存進這個瀏覽器。這次可以照常使用，重新整理後要重新匯入。"); } }
}
const dirtyHist = new Set();
function save(tid){ state.updatedAt = Date.now(); dirtyHist.add(tid || state.activeId); saveLocal(); schedulePush(); }
let toastT;
function toast(msg){ const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 4200); }
function status(msg, alert){ const s = $("#status"); s.textContent = msg || ""; s.classList.toggle("alert", !!alert); }

/* ---------------- sync to the viewer's own Claude account (private per person) ---------------- */
const cloud = { db:null, uid:null };
let queue = Promise.resolve(), pending = 0, pushTimer = null;
function enqueue(fn){ pending++; queue = queue.then(fn).catch(e => setSync(e && e.code === "quota_exceeded" ? "full" : "error")).finally(() => { pending--; }); return queue; }
const base = () => "data/users/" + cloud.uid;
const profileRef = () => cloud.db.doc(base() + "/profile");
const histRef = id => cloud.db.doc(base() + "/hist-" + id);
const partRef = (id, i) => cloud.db.doc(base() + "/part-" + id + "-" + i);
function partsOf(text){
  const out = []; let i = 0;
  while(i < text.length){
    let n = Math.min(text.length - i, 60000);
    while(n > 2000 && bytes(text.slice(i, i+n)) > 170000) n = Math.floor(n * 0.8);
    out.push(text.slice(i, i+n)); i += n;
  }
  return out.length ? out : [""];
}
function setSync(s){
  const el = $("#syncLine");
  const t = { local:"資料存在這台裝置", syncing:"同步中…", synced:"已同步到你的 Claude 帳號，手機打開同一頁就能用", error:"同步失敗，資料仍在這台裝置；重新打開頁面會再試", full:"雲端空間已滿，請刪除用不到的報告" }[s] || "";
  el.className = "sync " + (s === "synced" ? "ok" : (s === "error" || s === "full") ? "warn" : "");
  el.querySelector("span").textContent = t;
}
function profilePayload(){
  const { fontSize, ...settings } = state.settings;
  return { schema:2, settings, activeId:state.activeId, updatedAt: state.updatedAt || Date.now(),
    talks: state.talks.map(t => ({ id:t.id, title:t.title, venue:t.venue, date:t.date, notes:t.notes, predicted:t.predicted, created:t.created,
      docs: t.docs.map(d => ({ id:d.id, name:d.name, pages:d.pages || null, parts:d.parts || 0, refsRemoved:d.refsRemoved || 0 })) })) };
}
function historyPayload(t){
  return { items: t.history.filter(h => h.raw).slice(0, 200).map(h => ({ id:h.id, n:h.n, time:h.time, raw:h.raw, clean:h.clean, zh:h.zh, intent:h.intent, answer:h.answer, answerZh:h.answerZh, evidence:h.evidence })) };
}
function schedulePush(){
  if(!cloud.db) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => enqueue(async () => {
    setSync("syncing");
    await profileRef().set(profilePayload());
    const ids = [...dirtyHist]; dirtyHist.clear();
    for(const id of ids){ const t = state.talks.find(x => x.id === id); if(t) await histRef(id).set(historyPayload(t)); }
    setSync("synced");
  }), 900);
}
async function pushDocParts(d){
  const parts = partsOf(d.text);
  for(let i = 0; i < parts.length; i++) await partRef(d.id, i).set({ t:parts[i] });
  d.parts = parts.length;
}
function syncAddDoc(d){ if(cloud.db) enqueue(async () => { setSync("syncing"); await pushDocParts(d); }); }
function syncRemoveDoc(d){ if(!cloud.db) return; const n = d.parts || 0; enqueue(async () => { for(let i = 0; i < n; i++) await partRef(d.id, i).delete(); }); }
function syncRemoveTalk(t){ if(!cloud.db) return; t.docs.forEach(syncRemoveDoc); enqueue(() => histRef(t.id).delete()); }
function pushEverything(){
  state.talks.forEach(t => { t.docs.filter(d => !d.parts).forEach(d => enqueue(() => pushDocParts(d))); dirtyHist.add(t.id); });
  save();
}
async function pull(first){
  if(!cloud.db || pending) return;
  try{
    const snap = await profileRef().get();
    if(!snap.exists){
      if(first && state.talks.some(t => t.docs.length || t.title || t.notes || t.history.length)) pushEverything();
      else setSync("synced");
      return;
    }
    const p = snap.data() || {};
    const remote = Number(p.updatedAt) || 0, local = Number(state.updatedAt) || 0;
    if(remote < local){ pushEverything(); return; }
    if(remote === local && !first){ setSync("synced"); return; }
    setSync("syncing");
    const legacy = !Array.isArray(p.talks);
    const remoteTalks = legacy
      ? [{ id: state.talks[0].id, title:p.title || "", notes:p.notes || "", predicted:p.predicted || [], docs:p.docs || [], legacyHist:true }]
      : p.talks;
    const localDocs = new Map(), localTalks = new Map(state.talks.map(t => [t.id, t]));
    state.talks.forEach(t => t.docs.forEach(d => localDocs.set(d.id, d)));
    const next = [];
    for(const rt of remoteTalks){
      const docs = [];
      for(const d of (Array.isArray(rt.docs) ? rt.docs : [])){
        const mine = localDocs.get(d.id);
        if(mine && mine.text){ mine.parts = d.parts; docs.push(mine); continue; }
        let text = "";
        for(let i = 0; i < (d.parts || 0); i++){ const s = await partRef(d.id, i).get(); if(s.exists) text += String((s.data() || {}).t || ""); }
        docs.push({ id:d.id, name:d.name, pages:d.pages || null, parts:d.parts, refsRemoved:d.refsRemoved || 0, text });
      }
      const hs = await (rt.legacyHist ? cloud.db.doc(base() + "/history") : histRef(rt.id)).get();
      const lt = localTalks.get(rt.id);
      const byId = new Map(((lt && lt.history) || []).map(h => [h.id, h]));
      if(hs.exists) for(const it of ((hs.data() || {}).items || [])) if(!byId.has(it.id)) byId.set(it.id, it);
      next.push(fixTalk({ id:rt.id, title:rt.title || "", venue:rt.venue || "", date:rt.date || "", notes:rt.notes || "", predicted:Array.isArray(rt.predicted) ? rt.predicted : [],
        created:rt.created || Date.now(), docs, history:[...byId.values()].sort((a, b) => b.time - a.time) }));
    }
    if(pending) return;   // a local change started meanwhile; it wins
    if(!next.length) next.push(newTalk());
    state.talks = next;
    if(!state.talks.some(t => t.id === state.activeId)) state.activeId = (state.talks.some(t => t.id === p.activeId) ? p.activeId : state.talks[0].id);
    state.settings = { ...DEF, ...(p.settings || {}), fontSize: state.settings.fontSize, provider: state.settings.provider, modelQuick: state.settings.modelQuick, modelQuality: state.settings.modelQuality };
    chunkCache.clear();
    if(cur && !T().history.includes(cur)) { cur = null; viewing = null; }
    state.updatedAt = remote;
    saveLocal(); bindSettings(); refreshTalk(true);
    if(legacy) pushEverything();
    setSync("synced");
  }catch(e){ setSync("error"); }
}
async function initCloud(){
  if(!IN_VIEWER){ setSync("local"); return; }
  try{
    const [db, user] = await Promise.all([window.claude.use("db"), window.claude.use("user")]);
    const uid = user ? await user.id() : null;
    if(!db || !uid){ setSync("local"); return; }
    cloud.db = db; cloud.uid = uid;
    setSync("syncing");
    await pull(true);
    document.addEventListener("visibilitychange", () => { if(document.visibilityState === "visible") pull(false); });
  }catch(e){ setSync("local"); }
}

/* ---------------- talks: switch, add, delete, export ---------------- */
function talkLabel(t){
  const n = t.history.filter(h => h.raw).length;
  return (t.title || "未命名報告") + (t.date ? " · " + t.date : "") + " · " + t.docs.length + " 份資料" + (n ? " · " + n + " 題" : "");
}
function renderTalks(){
  const sel = $("#talkSelect"); sel.textContent = "";
  [...state.talks].sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.created - a.created).forEach(t => {
    const o = document.createElement("option"); o.value = t.id; o.textContent = talkLabel(t); sel.appendChild(o);
  });
  sel.value = state.activeId;
  $("#talkCount").textContent = state.talks.length > 1 ? "共 " + state.talks.length + " 場" : "";
}
function refreshTalk(resetOpen){
  bindTalkFields(); renderTalks(); renderDocs(resetOpen); renderPred(); renderAll();
}
function switchTalk(id){
  if(id === state.activeId) return;
  if(listening) stopMic();
  clearTimeout(autoT);
  state.activeId = id; cur = null; viewing = null; qaStart = null;
  q().value = ""; grow(); $("#interim").textContent = "";
  saveLocal(); refreshTalk(true);
  toast("已切換到「" + (T().title || "未命名報告") + "」");
}
function addTalk(){
  const t = newTalk(); state.talks.push(t);
  switchTalk(t.id); save(t.id);
  $("#prep").open = true; $("#prep").scrollIntoView({behavior:"smooth", block:"start"});
  setTimeout(() => $("#talkTitle").focus(), 350);
}
function deleteTalk(){
  const t = T();
  if(!t) return;
  const label = t.title || "未命名報告";
  if(listening) stopMic();
  clearTimeout(autoT);
  (t.history || []).forEach(h => {
    const c = ctls.get(h.id);
    if(c){ c.a && c.a.abort(); c.t && c.t.abort(); ctls.delete(h.id); }
  });
  syncRemoveTalk(t);
  (t.docs || []).forEach(d => chunkCache.delete(d.id));
  state.talks = state.talks.filter(x => x.id !== t.id);
  if(!state.talks.length) state.talks.push(newTalk());
  const sorted = [...state.talks].sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.created - a.created);
  state.activeId = sorted[0].id;
  cur = null; viewing = null; qaStart = null;
  q().value = ""; grow(); $("#interim").textContent = "";
  save(); refreshTalk(true);
  toast("已刪除「" + label + "」");
}
function exportMd(){
  const t = T(), items = t.history.filter(h => h.raw).slice().reverse();
  if(!items.length){ toast("這場報告還沒有問答紀錄。"); return null; }
  const L = ["# " + (t.title || "未命名報告"), ""];
  if(t.venue || t.date) L.push([t.venue, t.date].filter(Boolean).join(" · "), "");
  items.forEach(h => {
    L.push("## Q" + h.n + " · " + new Date(h.time).toLocaleString("zh-TW", {month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit"}), "");
    L.push("**提問**：" + (h.clean || h.raw), "");
    if(h.zh) L.push("**中文**：" + h.zh, "");
    if(h.answer) L.push("**回答**：", "", h.answer, "");
    if(h.answerZh && !/^同上/.test(h.answerZh)) L.push("**中文對照**：", "", h.answerZh, "");
    if(h.evidence) L.push("**論文依據**：", "", h.evidence, "");
  });
  return { filename: ((t.title || "PaperCue").replace(/[\\/:*?"<>|]+/g, " ").slice(0, 60).trim() || "PaperCue") + " 問答紀錄.md", data: L.join("\n") };
}
async function exportRecord(){
  const f = exportMd(); if(!f) return;
  if(IN_VIEWER){
    let dl = null; try{ dl = await window.claude.use("downloads"); }catch(e){}
    if(!dl){ toast("這裡無法下載檔案。"); return; }
    try{ await dl.save(f); }catch(e){ if(e && e.code !== "declined") toast("匯出失敗，稍後再試一次。"); }
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([f.data], {type:"text/markdown"})); a.download = f.filename;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/* ---------------- AI engine ---------------- */
/* why: "" = fine, "outside" = opened as the web/file version, "noclaude" = inside a Claude view that does not offer Claude to pages */
const engine = { mode:"pending", sample:null, why:"" };
let FRAMED = false; try{ FRAMED = window.self !== window.top; }catch(e){ FRAMED = true; }
const NO_ENGINE_MSG = {
  outside:"請先到最下方「設定」選擇 AI 供應商並貼上金鑰，就能開始翻譯與回答。金鑰只存在這台裝置的瀏覽器。",
  noclaude:"這個畫面沒有把 Claude 提供給頁面使用。請改用瀏覽器登入 claude.ai 後打開 PaperCue（電腦或手機都可以）；若是用 Claude App 開的，可以先更新 App，或改用瀏覽器。"
};
async function initEngine(){
  renderStatus();
  let s = null;
  if(IN_VIEWER){ try{ s = await window.claude.use("sample"); }catch(e){} }
  if(s){ engine.sample = s; engine.mode = "claude"; engine.why = ""; }
  else {
    engine.why = (IN_VIEWER || FRAMED) ? "noclaude" : "outside";
    engine.mode = curKey() ? "api" : "none";
  }
  renderStatus(); renderConn();
  if(engine.mode === "none") status(NO_ENGINE_MSG[engine.why], true);
}
let engineReady = null;
async function needEngine(){
  if(engine.mode === "pending"){ status("正在連線 Claude…"); await engineReady; }
  if(engine.mode === "none"){ status(NO_ENGINE_MSG[engine.why] || errMsg({code:"no_engine"}), true); return false; }
  return true;
}
function renderStatus(){
  const p = $("#statusPill"), t = $("#statusText");
  p.classList.remove("ok", "warn");
  if(engine.mode === "claude"){ p.classList.add("ok"); t.textContent = "Claude 已連線"; }
  else if(engine.mode === "api"){ p.classList.add("ok"); t.textContent = PROVIDERS[prov()].name + " 金鑰已設定"; }
  else if(engine.mode === "pending"){ t.textContent = "連線中…"; }
  else { p.classList.add("warn"); t.textContent = engine.why === "noclaude" ? "Claude 無法連線" : "需要 API 金鑰"; }
}
function renderProvider(){
  const p = prov(), info = PROVIDERS[p];
  $("#provider").value = p;
  const box = $("#providerDesc");
  box.textContent = "";
  info.desc.forEach(parts => {
    const el = document.createElement("p");
    el.className = "muted";
    el.style.margin = "0";
    parts.forEach(part => {
      if(typeof part === "string"){ el.appendChild(document.createTextNode(part)); }
      else if(part.href){
        const a = document.createElement("a");
        a.href = part.href; a.target = "_blank"; a.rel = "noopener"; a.textContent = part.text;
        el.appendChild(a);
      }else if(part.code){
        const c = document.createElement("code");
        c.textContent = part.code;
        el.appendChild(c);
      }
    });
    box.appendChild(el);
  });
  const link = $("#modelHelpLink");
  link.href = info.modelsUrl;
  link.textContent = info.modelsLabel;
  $("#apiKey").placeholder = info.placeholder;
}
function renderConn(){
  $("#connClaude").hidden = engine.mode !== "claude";
  $("#connApi").hidden = engine.mode === "claude" || engine.mode === "pending";
  $("#connWhy").hidden = !(engine.mode === "none" || engine.mode === "api") || !engine.why;
  $("#connWhy").textContent = NO_ENGINE_MSG[engine.why] || "";
  renderProvider();
}
// ---- BEGIN sse-parse ----
function buildRequest(provider, key, model, prompt, origin, maxTokens){
  const mt = maxTokens || 4000;
  if(provider === "openrouter"){
    const headers = { "Content-Type":"application/json", "Authorization":"Bearer " + key, "X-Title":"PaperCue" };
    if(origin) headers["HTTP-Referer"] = origin;
    return {
      url: "https://openrouter.ai/api/v1/chat/completions",
      headers,
      body: { model, max_tokens:mt, stream:true, messages:[{role:"user", content:prompt}] }
    };
  }
  if(provider === "openai"){
    return {
      url: "https://api.openai.com/v1/chat/completions",
      headers: { "Content-Type":"application/json", "Authorization":"Bearer " + key },
      body: { model, stream:true, max_completion_tokens:mt, messages:[{role:"user", content:prompt}] }
    };
  }
  if(provider === "gemini"){
    return {
      url: "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":streamGenerateContent?alt=sse",
      headers: { "Content-Type":"application/json", "x-goog-api-key":key },
      body: { contents:[{role:"user", parts:[{text:prompt}]}], generationConfig:{ maxOutputTokens:mt } }
    };
  }
  return {
    url: "https://api.anthropic.com/v1/messages",
    headers: { "content-type":"application/json", "x-api-key":key, "anthropic-version":"2023-06-01", "anthropic-dangerous-direct-browser-access":"true" },
    body: { model, max_tokens:mt, stream:true, messages:[{role:"user", content:prompt}] }
  };
}
function extractErrorObj(body){
  if(!body || typeof body !== "object") return null;
  const root = Array.isArray(body) ? body[0] : body;
  return root && typeof root === "object" ? root.error || null : null;
}
function extractErrorMessage(body){
  const err = extractErrorObj(body);
  if(!err) return "";
  return (typeof err === "string" ? err : err.message) || "";
}
function httpErrorCode(provider, status, body){
  if(status === 401) return "bad_key";
  if(provider === "openrouter" && status === 402) return "no_credit";
  if(provider === "openai" && status === 429){
    const err = extractErrorObj(body);
    if(err && typeof err === "object" && (err.code === "insufficient_quota" || err.type === "insufficient_quota")) return "no_credit";
    return "rate_limited";
  }
  if(provider === "gemini"){
    if(status === 403) return "bad_key";
    if(status === 400){
      const err = extractErrorObj(body);
      if(err && typeof err === "object"){
        const msg = String(err.message || "");
        const hasInvalid = Array.isArray(err.details) && err.details.some(d => d && (d.reason === "API_KEY_INVALID" || JSON.stringify(d).includes("API_KEY_INVALID")));
        if(/API key not valid/i.test(msg) || hasInvalid) return "bad_key";
      }
    }
  }
  if(status === 429) return "rate_limited";
  return "api_error";
}
function parseSseLine(provider, line){
  const s = (line || "").trim();
  if(!s || s.startsWith(":") || !s.startsWith("data:")) return {};
  const payload = s.slice(5).trim();
  if(!payload) return {};
  if((provider === "openrouter" || provider === "openai") && payload === "[DONE]") return { done:true };
  let ev;
  try{ ev = JSON.parse(payload); }catch(e){ return {}; }
  if(!ev || typeof ev !== "object") return {};
  if(provider === "openrouter" || provider === "openai"){
    if(ev.error) return { error: (typeof ev.error === "string" ? ev.error : ev.error.message) || "" };
    const ch = ev.choices && ev.choices[0];
    const c = ch && ch.delta && ch.delta.content;
    const r = typeof c === "string" && c ? { text:c } : {};
    if(ch && ch.finish_reason === "length") r.truncated = true;
    return r;
  }
  if(provider === "gemini"){
    if(ev.error) return { error: (typeof ev.error === "string" ? ev.error : ev.error.message) || "" };
    if(ev.promptFeedback && ev.promptFeedback.blockReason){
      return { error: "內容被 Gemini 安全機制擋下（" + ev.promptFeedback.blockReason + "）" };
    }
    const parts = ev.candidates && ev.candidates[0] && ev.candidates[0].content && ev.candidates[0].content.parts;
    const cut = !!(ev.candidates && ev.candidates[0] && ev.candidates[0].finishReason === "MAX_TOKENS");
    if(!Array.isArray(parts)) return cut ? { truncated:true } : {};
    let text = "";
    for(const p of parts){
      if(p && p.thought !== true && typeof p.text === "string") text += p.text;
    }
    const r = text ? { text } : {};
    if(cut) r.truncated = true;
    return r;
  }
  if(ev.type === "content_block_delta" && ev.delta && ev.delta.type === "text_delta"){
    return typeof ev.delta.text === "string" && ev.delta.text ? { text:ev.delta.text } : {};
  }
  if(ev.type === "error"){
    return { error: (ev.error && ev.error.message) || "" };
  }
  if(ev.type === "message_delta" && ev.delta && ev.delta.stop_reason === "max_tokens") return { truncated:true };
  return {};
}
async function readSse(provider, body, onText, meta){
  const reader = body.getReader(), dec = new TextDecoder();
  let buf = "", text = "", finished = false;
  const feed = line => {
    const r = parseSseLine(provider, line);
    if("error" in r) throw { code:"api_error", message:r.error };
    if(r.truncated && meta) meta.truncated = true;
    if(r.done){ finished = true; return; }
    if(r.text){ text += r.text; onText && onText({ text }); }
  };
  try{
    for(;;){
      const { value, done } = await reader.read();
      if(done){
        buf += dec.decode();
        if(buf.trim()) feed(buf);
        break;
      }
      buf += dec.decode(value, { stream:true });
      let i;
      while((i = buf.indexOf("\n")) >= 0){
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        feed(line);
        if(finished) break;
      }
      if(finished){ try{ await reader.cancel(); }catch(e){} break; }
    }
  }catch(e){
    if(e && e.name === "AbortError") throw { code:"cancelled", text };
    throw e;
  }
  return text;
}
// ---- END sse-parse ----
let lastTruncated = false;
async function apiStream(prompt, tier, onText, signal){
  const provider = prov(), key = curKey();
  const model = tier === "quick" ? S().modelQuick : S().modelQuality;
  const req = buildRequest(provider, key, model, prompt, location.origin, tier === "quick" ? 4000 : 16000);
  let res;
  try{
    res = await fetch(req.url, { method:"POST", signal, headers:req.headers, body:JSON.stringify(req.body) });
  }catch(e){ if(e && e.name === "AbortError") throw {code:"cancelled"}; throw {code:"network", message:String(e)}; }
  if(!res.ok){
    let body = null; try{ body = await res.json(); }catch(e){}
    throw { code: httpErrorCode(provider, res.status, body), message: extractErrorMessage(body) };
  }
  const meta = { truncated:false };
  const text = await readSse(provider, res.body, onText, meta);
  lastTruncated = meta.truncated;
  if(!text.trim()) throw {code: meta.truncated ? "truncated" : "empty_completion"};
  return text;
}
async function ask(prompt, {tier="quick", onText, signal} = {}){
  if(engine.mode === "claude"){ const r = await engine.sample(prompt, {modelTier:tier, onText, signal, cache:false}); return r.text; }
  if(engine.mode === "api") return apiStream(prompt, tier, onText, signal);
  throw {code:"no_engine"};
}
async function askJson(prompt, tier){
  if(engine.mode === "claude") return engine.sample.json(prompt, {modelTier:tier});
  lastTruncated = false;
  const text = await ask(prompt, {tier});
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1] : text;
  const arrAt = body.search(/\[\s*\{/);
  const a = arrAt >= 0 ? arrAt : body.search(/[\[{]/), b = Math.max(body.lastIndexOf("]"), body.lastIndexOf("}"));
  try{ return JSON.parse(body.slice(a, b + 1)); }catch(e){ throw {code: lastTruncated ? "truncated" : "invalid_json"}; }
}
function errMsg(e){
  const m = {
    not_granted:"你沒有允許這個頁面使用 Claude。從頁面的「權限」選單重新開啟後再按一次。",
    sampling_disabled:"這個帳號目前無法使用 Claude。",
    rate_limited:"使用太頻繁或已達用量上限，等一下再按一次。",
    session_expired:"登入已過期。重新登入 claude.ai 後再試。",
    prompt_too_large:"資料太長。到「會前準備」移除部分檔案再試。",
    refused:"AI 沒有回應這個內容，換個說法再試。",
    empty_completion:"這次沒有產生內容，再按一次試試。",
    invalid_json:"格式解析失敗，再按一次試試。若一直失敗，可到「設定 › 進階」換一個品質優先模型。",
    truncated:"AI 的回覆太長被截斷了。可到「設定 › 進階」換一個品質優先模型，或移除部分論文檔案後再試。",
    bad_key:"API 金鑰無效。到「設定」檢查金鑰。",
    no_credit:PROVIDERS[prov()].name + " 額度不足，請到該平台儲值。",
    network:"連不上 AI，檢查網路後再試。",
    no_engine:"還沒連上 AI。到「設定」完成連線後再試。"
  };
  return m[e && e.code] || ("發生錯誤，再按一次試試。" + (e && e.message ? "（" + String(e.message).slice(0, 140) + "）" : ""));
}

/* ---------------- retrieval: pick the paper passages that match the question ---------------- */
const enc = new TextEncoder();
const bytes = s => enc.encode(s).length;
const STOP = new Set("the and for with that this from are was were you your our can how what why which when where does did have has had into about there their they them then than but not all any some more most such also its on in of to is be as at by or if so do we me my us would could should will just very really".split(" "));
function terms(t){
  t = t.toLowerCase(); const out = [];
  for(const w of (t.match(/[a-z][a-z0-9\-]{2,}/g) || [])) if(!STOP.has(w)) out.push(w);
  for(const s of (t.match(/[぀-ヿ㐀-鿿가-힯]+/g) || [])) for(let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
}
const chunkCache = new Map();
function chunks(doc){
  if(chunkCache.has(doc.id)) return chunkCache.get(doc.id);
  const text = doc.text, size = 1200, out = [], marks = [];
  const re = /\[第 (\d+) 頁\]/g; let m;
  while((m = re.exec(text))) marks.push([m.index, m[1]]);
  const pageAt = pos => { let p = null; for(const [ix, pg] of marks){ if(ix <= pos) p = pg; else break; } return p; };
  let i = 0;
  while(i < text.length){
    let end = Math.min(text.length, i + size);
    if(end < text.length){ const c = Math.max(text.lastIndexOf(". ", end), text.lastIndexOf("\n", end), text.lastIndexOf("。", end)); if(c > i + size * 0.5) end = c + 1; }
    const piece = text.slice(i, end).trim();
    if(piece){ const tf = new Map(); for(const w of terms(piece)) tf.set(w, (tf.get(w) || 0) + 1); out.push({doc:doc.name, idx:out.length, page:pageAt(i), text:piece, tf}); }
    i = end;
  }
  chunkCache.set(doc.id, out); return out;
}
function buildContext(query, budget){
  const docs = T().docs;
  if(!docs.length) return "";
  const full = docs.map(d => "=== " + d.name + " ===\n" + d.text).join("\n\n");
  if(bytes(full) <= budget) return full;
  const all = []; docs.forEach((d, di) => chunks(d).forEach(c => all.push({...c, di})));
  const df = new Map(); all.forEach(c => { for(const w of c.tf.keys()) df.set(w, (df.get(w) || 0) + 1); });
  const N = all.length, q = [...new Set(terms(query))];
  all.forEach(c => { let s = 0; for(const w of q){ const f = c.tf.get(w); if(f) s += (1 + Math.log(f)) * Math.log(1 + N / df.get(w)); } c.score = s; });
  const picked = []; let used = 0;
  const add = c => { const b = bytes(c.text) + 50; if(used + b > budget) return; picked.push(c); used += b; };
  all.filter(c => c.idx === 0).forEach(add);
  [...all].filter(c => c.idx !== 0).sort((a, b) => b.score - a.score).forEach(add);
  picked.sort((a, b) => a.di - b.di || a.idx - b.idx);
  return picked.map(c => "[" + c.doc + (c.page ? " · 第 " + c.page + " 頁起" : " · 段落 " + (c.idx + 1)) + "]\n" + c.text).join("\n\n");
}

/* ---------------- prompts ---------------- */
const LANG_NAME = {"en-US":"English","ja-JP":"Japanese","ko-KR":"Korean","zh-TW":"Chinese","de-DE":"German","fr-FR":"French","es-ES":"Spanish"};
const LANG_ZH = {"en-US":"英文","ja-JP":"日文","ko-KR":"韓文","zh-TW":"中文","de-DE":"德文","fr-FR":"法文","es-ES":"西班牙文"};
const REPLY = { same:"the same language the question was asked in", en:"English", zh:"Traditional Chinese (Taiwan)", ja:"Japanese" };
const LENGTH = {
  brief:"must be speakable in about 15 seconds: at most 40 English words (or 60 Chinese characters / equivalent in other languages), opening and closing included",
  short:"must be speakable within 30 seconds: at most 70 English words (or 110 Chinese characters / equivalent in other languages), opening and closing included. This limit is strict; cut detail before exceeding it",
  standard:"about 60 seconds: at most 140 English words (or 220 Chinese characters), opening and closing included",
  long:"about 90 seconds: at most 210 English words (or 330 Chinese characters), opening and closing included; structure the middle as main point, evidence from the paper, then implication"
};
const POLITE = "- Structure: (1) one short, sincere polite opening that thanks the asker or acknowledges the question (vary it, e.g. \"Thank you for the question.\", \"Thanks, that's a great point.\", \"Thank you for raising this.\"; in Chinese e.g. 謝謝您的提問。), (2) the core answer, (3) one short polite closing (vary it, e.g. \"I hope that answers your question.\", \"Happy to discuss more after the session.\", \"Thank you again.\"; in Chinese e.g. 希望有回答到您的問題，謝謝。). Keep the opening and closing to a few words each so the core answer gets most of the time; no over-the-top praise.\n";
function translatePrompt(raw){
  const topic = [
    T().title ? "Talk title: " + T().title : "",
    T().notes ? "Presenter notes: " + T().notes.slice(0, 400) : "",
    T().docs[0] ? "Paper opening: " + T().docs[0].text.slice(0, 2000) : ""
  ].filter(Boolean).join("\n");
  return "An audience member is asking a question during the Q&A after an academic conference talk. Below is the question so far, usually a live speech-recognition transcript in " + (LANG_NAME[S().audLang] || "English") + ", which may contain recognition errors or be unfinished.\n\n" +
    (topic ? "Context for fixing technical terms:\n" + topic + "\n\n" : "") +
    "Transcript:\n\"\"\"\n" + raw + "\n\"\"\"\n\n" +
    (topic ? "Note: Speech recognition may mishear proper nouns (model names, datasets, method names, author names). Please correct them using the terminology in the paper context above before translating; if a term was clearly corrected from the transcript, reflect the paper's spelling/wording in the Traditional Chinese translation as well.\n\n" : "") +
    "Output exactly these three sections, each marker on its own line, nothing before the first marker:\n[CLEAN]\nthe question as the speaker most likely meant it, in its original language, with recognition errors fixed\n[ZH]\na natural Traditional Chinese (Taiwan) translation\n[INTENT]\none short line in Traditional Chinese naming what they really want to know (e.g. 質疑樣本數是否足夠)";
}
function rehearsed(t){
  const ps = (t.predicted || []).filter(p => p && p.q && (p.direction || p.a));
  if(!ps.length) return "";
  return "<rehearsed_answers>\n" + ps.map((p, i) => "R" + (i + 1) + ". Q: " + p.q + (p.direction ? "\n   Direction: " + p.direction : "") + (Array.isArray(p.points) && p.points.length ? "\n   Key points: " + p.points.join("; ") : "") + (p.avoid ? "\n   Avoid: " + p.avoid : "") + (p.a ? "\n   Rehearsed answer: " + p.a : "")).join("\n") + "\n</rehearsed_answers>\n";
}
function answerPrompt(item, mod){
  const ctx = buildContext(item.raw, S().speed === "quick" ? 70000 : 160000);
  const prev = talkOf(item).history.filter(h => h.id !== item.id && h.n < item.n && h.raw).slice(0, 3).map(h => "Q" + h.n + ": " + (h.clean || h.raw)).join("\n");
  const len = mod && mod.length ? LENGTH[mod.length] : LENGTH[S().length];
  let extra = "";
  if(mod && mod.hint) extra += "\n- The presenter asks you to adjust the answer this way (written in Chinese): " + mod.hint;
  if(mod && mod.again) extra += "\n- Give a fresh alternative phrasing, different from a typical first draft.";
  return "You are helping a researcher answer an audience question live, during the Q&A right after their conference talk. Draft what the presenter can say aloud right now.\n\n" +
    "<talk_title>" + (T().title || "(not given)") + "</talk_title>\n" +
    "<presenter_notes>\n" + (T().notes || "(none)") + "\n</presenter_notes>\n" +
    rehearsed(talkOf(item)) +
    "<paper_materials>\n" + (ctx || "(no materials uploaded)") + "\n</paper_materials>\n" +
    (prev ? "<earlier_questions>\n" + prev + "\n</earlier_questions>\n" : "") +
    "\nAudience question (speech-recognition transcript, may contain errors):\n\"\"\"\n" + item.raw + "\n\"\"\"\n\n" +
    "Guidelines:\n- Work out the intended question even if the transcript has recognition errors: speech recognition may mishear proper nouns (model names, datasets, method names, author names), so correct them against the paper materials and use the paper's own terminology in both the answer and its Traditional Chinese translation.\n" +
    "- Ground every claim in the materials and presenter notes. If they do not cover the question, answer gracefully and honestly (e.g. acknowledge it as a limitation or future work). Never invent results, numbers or citations.\n" +
    "- Spoken, natural, confident first-person plural (\"we\"). Length: " + len + ".\n" +
    POLITE +
    "- Respect anything the presenter notes say not to mention.\n" +
    "- If the question matches one of the rehearsed questions, stay consistent with its direction and answer, adapted to the exact wording asked.\n" +
    "- Answer language: " + REPLY[S().replyLang] + "." + extra + "\n\n" +
    "Output exactly these three sections, each marker on its own line, nothing before the first marker:\n[ANSWER]\nthe answer to say aloud\n[ZH]\nTraditional Chinese (Taiwan) translation of the answer. If the answer is already in Chinese, write only: 同上\n[EVIDENCE]\n2-4 short lines starting with \"- \", in Traditional Chinese: the supporting facts from the paper, each with its page number (e.g. p.4) taken from the [第 N 頁] markers when available; if the paper does not cover the question, say 論文未直接涵蓋 and what the answer relies on instead; last line starts with 可能追問： and names a likely follow-up question.";
}
function sections(text, keys){
  text = text.replace(/\[[A-Z]{0,8}$/, "");
  const re = new RegExp("\\[(" + keys.join("|") + ")\\]", "g"), marks = [], out = {};
  let m; while((m = re.exec(text))) marks.push({k:m[1], s:m.index, e:re.lastIndex});
  if(!marks.length){ out[keys[0]] = text.trim(); return out; }
  marks.forEach((mk, i) => { out[mk.k] = text.slice(mk.e, i + 1 < marks.length ? marks[i + 1].s : text.length).trim(); });
  return out;
}

/* ---------------- live flow ---------------- */
const EXAMPLE = { id:"example", n:1, example:true, time:Date.now(),
  raw:"You mentioned the model generalizes across sites, but your evaluation only used two hospitals. How confident are you about that claim?",
  clean:"You mentioned the model generalizes across sites, but your evaluation only used two hospitals. How confident are you about that claim?",
  zh:"你提到模型可以跨場域泛化，但評估只用了兩家醫院。你對這個說法有多大把握？",
  intent:"質疑外部效度：測試場域太少",
  answer:"Thank you for raising this. You're right that two sites is a limited test. Still, the two hospitals use different scanners and patient groups, and performance dropped by less than two points between them. We see this as early evidence, and a multi-site study is our next step. I hope that answers your question.",
  answerZh:"謝謝您提出這一點。兩個場域確實是有限的驗證。不過這兩家醫院的設備和病患族群都不同，而模型在兩院之間的表現差距不到兩個百分點。我們把這視為初步證據，多中心研究是下一步。希望有回答到您的問題。",
  evidence:"- p.6 跨院測試：兩院 AUC 差距 < 2 點（示範內容）\n- p.8 限制段落已提到場域數量不足\n- 可能追問：下一步打算加入哪些醫院？",
  status:"done", tStatus:"done" };

let cur = null, viewing = null, qaStart = null, autoT = null;
const ctls = new Map();
const q = () => $("#question");
function newId(){ return Math.random().toString(36).slice(2, 10); }
function view(){ return viewing || cur || T().history[0] || EXAMPLE; }
function noEngine(){ if(engine.mode === "none" || engine.mode === "pending"){ status(engine.mode === "pending" ? "正在連線 Claude，請稍候再按一次。" : (NO_ENGINE_MSG[engine.why] || errMsg({code:"no_engine"})), true); return true; } return false; }
function ensureItem(raw){
  if(!cur){
    const n = (T().history[0] ? T().history[0].n : 0) + 1;
    cur = { id:newId(), talkId:T().id, n, time:Date.now(), raw, clean:"", zh:"", intent:"", answer:"", answerZh:"", evidence:"", status:"idle", tStatus:"idle" };
    T().history.unshift(cur);
    if(!qaStart) qaStart = Date.now();
  }
  cur.raw = raw; viewing = null; return cur;
}
function setCtl(id, k, c){ const o = ctls.get(id) || {}; if(o[k]) o[k].abort(); o[k] = c; ctls.set(id, o); }

async function translateNow(){
  const raw = q().value.trim();
  if(!raw){ status("先收音或輸入問題。"); q().focus(); return; }
  if(!(await needEngine())) return;
  runTranslate(ensureItem(raw)); renderAll();
}
async function answerNow(){
  const raw = q().value.trim();
  if(!raw){ status("先收音或輸入問題。"); q().focus(); return; }
  if(!(await needEngine())) return;
  status("");
  if(listening) stopMic();
  const it = ensureItem(raw);
  if(it.tRaw !== raw) runTranslate(it);
  runAnswer(it); renderAll(); save();
  if(PHONE()){ q().blur(); setTimeout(() => $("#zhCard").scrollIntoView({behavior:"smooth", block:"start"}), 120); }
}
function newQuestion(){
  if(listening) stopMic();
  clearTimeout(autoT);
  cur = null; viewing = null; q().value = ""; grow(); $("#interim").textContent = "";
  renderAll(); status(MIC_WORKS ? "按「開始聽」收下一個問題。" : "點輸入框，用鍵盤的麥克風聽寫下一個問題。");
  $("#qCard").scrollIntoView({behavior:"smooth", block:"start"});
  if(!MIC_WORKS) setTimeout(() => q().focus(), 300);
}
function scheduleAuto(delay){
  if(!S().autoTranslate || engine.mode === "none" || engine.mode === "pending") return;
  clearTimeout(autoT);
  autoT = setTimeout(() => {
    const raw = q().value.trim();
    if(raw.length < 12 || (cur && cur.tRaw === raw)) return;
    runTranslate(ensureItem(raw)); renderAll();
  }, delay);
}
async function runTranslate(item){
  const ctl = new AbortController(); setCtl(item.id, "t", ctl);
  item.tRaw = item.raw; item.tStatus = "running"; item.tErr = "";
  if(item === view()) renderQuestion();
  try{
    const t = await ask(translatePrompt(item.raw), { tier:"quick", signal:ctl.signal, onText:({text}) => applyT(item, text) });
    applyT(item, t); item.tStatus = "done";
  }catch(e){ if(e.code === "cancelled") return; item.tStatus = "done"; item.tErr = errMsg(e); }
  if(item === view()) renderQuestion();
  renderHistory(); renderTalks(); save(item.talkId);
}
function applyT(item, text){
  const s = sections(text, ["CLEAN", "ZH", "INTENT"]);
  item.clean = s.CLEAN || ""; item.zh = s.ZH || ""; item.intent = s.INTENT || "";
  if(item === view()) renderQuestion();
}
async function runAnswer(item, mod){
  const ctl = new AbortController(); setCtl(item.id, "a", ctl);
  item.status = "running"; item.aErr = ""; item.answer = ""; item.answerZh = ""; item.evidence = ""; item.aRaw = item.raw;
  if(item === view()) renderAnswer();
  try{
    const text = await ask(answerPrompt(item, mod), { tier:S().speed, signal:ctl.signal, onText:({text}) => applyA(item, text) });
    applyA(item, text); item.status = "done";
  }catch(e){
    item.status = "done";
    if(e.text) applyA(item, e.text);
    if(e.code !== "cancelled") item.aErr = errMsg(e);
  }
  if(item === view()) renderAnswer();
  renderHistory(); renderTalks(); save(item.talkId);
}
function applyA(item, text){
  const s = sections(text, ["ANSWER", "ZH", "EVIDENCE"]);
  item.answer = s.ANSWER || ""; item.answerZh = s.ZH || ""; item.evidence = s.EVIDENCE || "";
  if(item === view()) renderAnswer();
}

/* ---------------- rendering ---------------- */
function paras(el, text){
  el.textContent = "";
  text.split(/\n+/).map(s => s.trim()).filter(Boolean).forEach(p => { const e = document.createElement("p"); e.textContent = p; el.appendChild(e); });
}
function thinking(el, msg){
  el.textContent = "";
  const d = document.createElement("div"); d.className = "thinking";
  d.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
  const s = document.createElement("span"); s.textContent = msg; d.appendChild(s); el.appendChild(d);
}
function placeholder(el, msg){ el.textContent = ""; const p = document.createElement("span"); p.className = "placeholder"; p.textContent = msg; el.appendChild(p); }
const hhmm = t => new Date(t).toLocaleTimeString("zh-TW", {hour:"2-digit", minute:"2-digit"});
function renderQuestion(){
  const it = view();
  $("#zhTag").hidden = !it.example;
  $("#zhMeta").textContent = it.example ? "" : "Q" + it.n + " · " + hhmm(it.time);
  const orig = it.clean || it.raw;
  $("#qOrig").textContent = orig; $("#qOrigWrap").hidden = !orig || !it.zh;
  if(it.zh) paras($("#zh"), it.zh);
  else if(it.tStatus === "running") thinking($("#zh"), "翻譯中…");
  else placeholder($("#zh"), "翻譯會顯示在這裡。");
  $("#intent").textContent = it.intent || "";
  $("#qErr").textContent = it.tErr || ""; $("#qErr").hidden = !it.tErr; $("#retryT").hidden = !it.tErr;
}
/* rough speaking time: English ~2.5 words/s, CJK ~4 characters/s */
function speakSecs(t){
  const cjk = (t.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) || []).length;
  const words = (t.replace(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g, " ").match(/[A-Za-z0-9'’-]+/g) || []).length;
  return Math.max(5, Math.round((words / 2.5 + cjk / 4) / 5) * 5);
}
function renderAnswer(){
  const it = view();
  const running = it.status === "running";
  $("#aCard").classList.toggle("streaming", running && !!it.answer);
  $("#stopA").hidden = !running;
  const stale = it === cur && !running && it.answer && q().value.trim() && q().value.trim() !== it.aRaw;
  $("#answerTag").textContent = it.example ? "示範 · 預先寫好的範例，送出第一個問題後就會換成你的內容"
    : running ? "正在對照論文擬答…"
    : stale ? "問題已修改，按「根據論文回答」更新"
    : it.answer ? "約 " + speakSecs(it.answer) + " 秒 · AI 草稿，請核對論文依據後再說" : "確認問題後，按「回答 ↗」";
  if(it.answer) paras($("#answer"), it.answer);
  else if(running) thinking($("#answer"), T().docs.length ? "正在對照你的論文…" : "尚未加入論文，回答會比較一般…");
  else placeholder($("#answer"), T().docs.length ? "回答會顯示在這裡。" : "先在「會前準備」加入論文，回答才會有依據。");
  const zh = (it.answerZh || "").trim();
  $("#answerZhWrap").hidden = !zh || /^同上/.test(zh);
  if(zh) paras($("#answerZh"), zh);
  const ul = $("#evidence"); ul.textContent = "";
  (it.evidence || "").split("\n").map(s => s.replace(/^[-•*]\s*/, "").trim()).filter(Boolean).forEach(t => { const li = document.createElement("li"); li.textContent = t; ul.appendChild(li); });
  const nEv = ul.children.length;
  $("#evidCount").textContent = nEv ? "（" + nEv + "）" : "";
  if(!nEv){ const li = document.createElement("li"); li.textContent = running ? "整理中…" : "產生回答後會列出引用的頁碼與重點。"; li.style.listStyle = "none"; ul.appendChild(li); }
  $("#aErr").textContent = it.aErr || ""; $("#aErr").hidden = !it.aErr;
  const dis = !!it.example || running;
  ["#reHint", "#reShort", "#reLong", "#reAgain", "#hintToggle"].forEach(s => $(s).disabled = dis);
  $("#hintInput").disabled = !!it.example;
}
function renderHistory(){
  const box = $("#history"); box.textContent = "";
  const items = T().history.filter(h => h.raw);
  $("#clearHist").hidden = !items.length; $("#exportBtn").hidden = !items.length;
  if(!items.length){ const e = document.createElement("div"); e.className = "empty"; e.textContent = "這場報告的問答會依序記錄在這裡，會同步保存，之後可以回看或匯出。"; box.appendChild(e); return; }
  const shown = view();
  items.forEach(h => {
    const b = document.createElement("button"); b.type = "button"; b.className = "hist-item";
    b.setAttribute("aria-current", h === shown ? "true" : "false");
    const m = document.createElement("span"); m.className = "h-meta"; m.textContent = "Q" + h.n + " " + hhmm(h.time);
    const t = document.createElement("span"); t.className = "h-text"; t.textContent = h.zh || h.clean || h.raw;
    b.append(m, t);
    b.onclick = () => { viewing = h === cur ? null : h; renderAll(); $("#zhCard").scrollIntoView({behavior:"smooth", block:"start"}); };
    box.appendChild(b);
  });
}
function renderAll(){ renderQuestion(); renderAnswer(); renderHistory(); }
function grow(){ const t = q(); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight + 2, 220) + "px"; }
function applyFont(){ document.documentElement.style.setProperty("--fs", S().fontSize + "px"); }
setInterval(() => {
  if(!qaStart){ $("#timer").textContent = ""; return; }
  const s = Math.floor((Date.now() - qaStart) / 1000);
  $("#timer").textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}, 1000);

/* ---------------- microphone (Gemini Live real-time + Browser SpeechRecognition) ---------------- */
let rec = null, listening = false, liveMic = null, liveSess = null;
function updateVu(rms){
  const bar = $("#vuBar"), meter = $("#vuMeter"), txt = $("#vuText");
  if(!bar || !meter || !txt) return;
  const pct = Math.min(100, Math.round(rms * 380));
  bar.style.width = pct + "%";
  meter.classList.toggle("voice", rms >= 0.015 && rms < 0.25);
  meter.classList.toggle("hot", rms >= 0.25);
  txt.textContent = rms > 0.001 ? (pct + "%") : "—";
}
async function refreshMicDevices(requestPerm){
  const sel = $("#micDevice");
  if(!sel || !window.PaperCueAudio) return;
  const devs = await window.PaperCueAudio.listAudioInputs(requestPerm);
  const saved = S().micDeviceId || "default";
  sel.textContent = "";
  const defOpt = document.createElement("option");
  defOpt.value = "default"; defOpt.textContent = "系統預設麥克風";
  sel.appendChild(defOpt);
  const dispOpt = document.createElement("option");
  dispOpt.value = "__display__"; dispOpt.textContent = "🖥️ 擷取分頁／系統聲音（Google Meet / Zoom）";
  sel.appendChild(dispOpt);
  devs.forEach(d => {
    if(!d.deviceId || d.deviceId === "default") return;
    const o = document.createElement("option");
    o.value = d.deviceId; o.textContent = d.label;
    sel.appendChild(o);
  });
  sel.value = [...sel.options].some(o => o.value === saved) ? saved : "default";
  S().micDeviceId = sel.value;
}
function setMic(){
  const l = $("#listen");
  const isLive = S().micEngine === "live";
  l.textContent = listening ? (isLive ? "● Gemini Live 串流中…" : "● 正在聽…") : (isLive ? "⚡ 開始即時串流" : ("● 開始聽" + (LANG_ZH[S().audLang] || "")));
  l.disabled = listening; $("#stop").disabled = !listening;
  l.classList.toggle("live", listening);
  $("#micState").textContent = listening ? (isLive ? "⚡ Live 即時翻譯" : "● 正在聽") : "尚未收音";
  $("#micState").classList.toggle("rec", listening);
  const devSel = $("#micDevice"), engSel = $("#micEngine");
  if(devSel) devSel.disabled = listening;
  if(engSel) engSel.disabled = listening;
}
async function startLiveMic(){
  const AudioCore = window.PaperCueAudio;
  if(!AudioCore){ status("音訊模組尚未載入，請重新整理頁面。", true); return; }
  const gKey = (state.apiKeys && state.apiKeys.gemini || "").trim();
  if(!gKey){
    status("使用 Gemini Live 超低延遲串流需要 Google Gemini API 金鑰。請在下方「設定」選擇 Google Gemini 並貼上金鑰，或切換為「瀏覽器內建語音辨識」。", true);
    $("#settingsCard").open = true;
    return;
  }
  if(cur && cur.answer){ cur = null; viewing = null; q().value = ""; renderAll(); }
  const glossary = AudioCore.extractGlossaryTerms(T().docs, 50).join(", ");
  listening = true; setMic();
  status(S().micDeviceId === "__display__"
    ? "請在跳出的視窗選擇 Google Meet／Zoom 分頁（或整個螢幕），並勾選「分享分頁音訊 / 分享系統音訊」…"
    : "正在連線 Gemini Live 並啟動外接麥克風…");
  let liveInput = q().value.trim();
  let liveZh = "";
  try{
    liveMic = new AudioCore.MicCapture({
      deviceId: S().micDeviceId || "default",
      packetMs: 100,
      onLevel: rms => updateVu(rms),
      onPcm: pcm => { if(liveSess) liveSess.sendPcm16k(pcm); },
      onEnded: () => { stopMic(); status("分頁／系統聲音分享已結束。"); }
    });
    const label = await liveMic.start();
    liveSess = new AudioCore.GeminiLiveSession({
      apiKey: gKey,
      model: S().geminiLiveModel || "gemini-4-live-translate",
      targetLang: "zh-TW",
      glossary,
      onInput: chunk => {
        liveInput = (liveInput + chunk).slice(-6000);
        q().value = liveInput.trim();
        grow();
        const it = ensureItem(q().value);
        it.clean = it.raw;
        it.tRaw = it.raw;
        renderQuestion();
      },
      onOutput: chunk => {
        liveZh += chunk;
        const it = ensureItem(q().value.trim() || "（即時語音輸入）");
        it.zh = liveZh.trim();
        it.tStatus = "done";
        it.tRaw = it.raw;
        renderQuestion();
      },
      onTurnComplete: () => {
        if(liveInput && !/\s$/.test(liveInput)) liveInput += " ";
        if(liveZh && !/\n$/.test(liveZh)) liveZh += "\n";
        renderHistory(); renderTalks(); save();
      },
      onGoAway: () => {
        status("Gemini Live 連線即將到達上限，請在空檔按停止後重新啟動。", true);
      },
      onError: msg => {
        status("Gemini Live 發生錯誤：" + msg, true);
        stopMic();
      },
      onClose: () => {
        if(listening){
          stopMic();
          status("Gemini Live 連線已關閉。可再按「開始即時串流」重連。");
        }
      }
    });
    await liveSess.connect();
    if(S().micDeviceId !== "__display__") refreshMicDevices(false);
    status("⚡ Gemini Live 即時串流中" + (label ? ("（" + label + "）") : "") + "，請保持頁面開啟。");
  }catch(err){
    stopMic();
    status("無法啟動 Gemini Live：" + (err && err.message ? err.message : String(err)), true);
  }
}
function startMic(){
  if(S().micEngine === "live" && !IN_VIEWER){ startLiveMic(); return; }
  if(S().micDeviceId === "__display__"){
    status("「擷取分頁／系統聲音」需搭配「⚡ Gemini Live 超低延遲串流」使用，請先切換左側引擎。", true);
    return;
  }
  if(!SR){ status("這個瀏覽器不支援內建語音辨識。請改選「⚡ Gemini Live 超低延遲串流」，或直接使用 Chrome／Safari。", true); return; }
  if(cur && cur.answer){ cur = null; viewing = null; q().value = ""; renderAll(); }
  try{
    rec = new SR(); rec.lang = S().audLang; rec.continuous = true; rec.interimResults = true;
    rec.onstart = () => { status("正在收音，請保持頁面開啟。"); };
    rec.onresult = e => {
      let interim = "", fin = "";
      for(let i = e.resultIndex; i < e.results.length; i++){ const r = e.results[i]; if(r.isFinal) fin += r[0].transcript + " "; else interim += r[0].transcript; }
      if(fin){ q().value = (q().value + " " + fin).trim().slice(-6000); grow(); scheduleAuto(900); renderAnswer(); }
      $("#interim").textContent = interim;
      if(interim) scheduleAuto(1800);
    };
    rec.onerror = e => {
      if(["not-allowed", "service-not-allowed", "audio-capture"].includes(e.error)){ listening = false; setMic(); status("無法使用麥克風。請在瀏覽器設定允許麥克風，或直接輸入問題。", true); }
      else if(e.error === "network"){ listening = false; setMic(); status("語音辨識需要網路，目前連不上。可以先直接輸入問題。", true); }
    };
    rec.onend = () => {
      $("#interim").textContent = "";
      if(listening){ try{ rec.start(); return; }catch(err){} }
      listening = false; setMic();
      if(q().value.trim()) status("收音已停止。確認問題後按「根據論文回答」。");
    };
    listening = true; setMic(); rec.start();
  }catch(err){ listening = false; setMic(); status("無法啟動收音，請再按一次或直接輸入問題。", true); }
}
function stopMic(){
  listening = false;
  try{ rec && rec.stop(); }catch(e){}
  if(liveMic){ try{ liveMic.stop(); }catch(e){} liveMic = null; }
  if(liveSess){ try{ liveSess.sendAudioStreamEnd(); liveSess.close(); }catch(e){} liveSess = null; }
  updateVu(0);
  setMic();
}

/* ---------------- import ---------------- */
function loadScript(src){
  return new Promise((res, rej) => {
    if(document.querySelector('script[src="' + src + '"]')){ res(); return; }
    const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("load")); document.head.appendChild(s);
  });
}
/* Drop the reference list: it is long, sent with every answer, and rarely helps. An appendix after it is kept. */
function stripRefs(text){
  const lines = text.split("\n");
  const head = /^\s*(?:\d+\.?|[IVX]+\.)?\s*(references|bibliography|works cited|literature cited|參考文獻|參考資料|引用文獻)\s*:?\s*$/i;
  const tail = /^\s*(?:[A-Z]\.?\s+)?(appendix|appendices|supplementary(?: materials?)?|附錄)\b/i;
  let total = 0, start = -1; const pos = [];
  lines.forEach(l => { pos.push(total); total += l.length + 1; });
  for(let i = lines.length - 1; i >= 0; i--){ if(head.test(lines[i]) && pos[i] > total * 0.4){ start = i; break; } }
  if(start < 0) return { text, removed:0 };
  let end = lines.length;
  for(let i = start + 1; i < lines.length; i++){ if(tail.test(lines[i])){ end = i; break; } }
  let lastPage = null;
  for(let i = start; i < end; i++){ const m = lines[i].match(/^\[第 \d+ 頁\]$/); if(m) lastPage = lines[i]; }
  const kept = lines.slice(0, start).concat(end < lines.length && lastPage && !/^\[第/.test(lines[end - 1] || "") ? [lastPage] : [], lines.slice(end));
  const out = kept.join("\n").trim();
  return { text:out, removed: text.length - out.length };
}
function tidy(t){ return t.replace(/\r/g, "").replace(/-\n(?=[a-z])/g, "").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim(); }
async function readPdf(file, onPage){
  await loadScript(PDFJS); await loadScript(PDFW);
  const lib = window.pdfjsLib; lib.GlobalWorkerOptions.workerSrc = PDFW;
  const pdf = await lib.getDocument({ data:new Uint8Array(await file.arrayBuffer()), isEvalSupported:false }).promise;
  const out = [];
  for(let p = 1; p <= pdf.numPages; p++){
    const tc = await (await pdf.getPage(p)).getTextContent();
    let s = ""; for(const it of tc.items){ s += it.str + (it.hasEOL ? "\n" : " "); }
    out.push("[第 " + p + " 頁]\n" + s); onPage && onPage(p, pdf.numPages);
  }
  return { text:tidy(out.join("\n\n")), pages:pdf.numPages };
}
async function readDocx(file){
  await loadScript(MAMMOTH);
  const r = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return { text:tidy(r.value), pages:null };
}
async function importFiles(files){
  const st = $("#importStatus"); st.hidden = false;
  for(const f of files){
    st.textContent = "讀取 " + f.name + " …";
    try{
      const ext = (f.name.split(".").pop() || "").toLowerCase();
      let r;
      if(ext === "pdf") r = await readPdf(f, (p, n) => { st.textContent = "讀取 " + f.name + "：第 " + p + " / " + n + " 頁"; });
      else if(ext === "docx") r = await readDocx(f);
      else r = { text:tidy(await f.text()), pages:null };
      if(!r.text || r.text.replace(/\[第 \d+ 頁\]/g, "").trim().length < 30){ toast(f.name + " 讀不到文字。掃描型 PDF 請改貼上文字。"); continue; }
      let removed = 0;
      if(S().skipRefs){ const sr = stripRefs(r.text); if(sr.removed > 500 && sr.text.length > 2000){ r.text = sr.text; removed = sr.removed; } }
      const d = { id:newId(), name:f.name, text:r.text, pages:r.pages, refsRemoved:removed };
      T().docs.push(d); syncAddDoc(d);
    }catch(e){ toast(f.name + " 讀取失敗，可以改用「貼上文字」加入內容。"); }
  }
  st.hidden = true; renderDocs(); renderTalks(); renderAnswer(); save();
}
function renderDocs(resetOpen){
  const box = $("#docs"); box.textContent = "";
  T().docs.forEach(d => {
    const row = document.createElement("div"); row.className = "doc";
    const l = document.createElement("div"); l.style.minWidth = "0";
    const n = document.createElement("div"); n.className = "doc-name"; n.textContent = d.name;
    const m = document.createElement("div"); m.className = "doc-meta"; m.textContent = (d.pages ? d.pages + " 頁 · " : "") + d.text.length.toLocaleString() + " 字元" + (d.refsRemoved ? " · 已略過參考文獻" : "");
    l.append(n, m);
    const b = document.createElement("button"); b.type = "button"; b.className = "btn small danger"; b.textContent = "移除";
    let armed = false, t;
    b.onclick = () => {
      if(!armed){ armed = true; b.textContent = "確定移除？"; t = setTimeout(() => { armed = false; b.textContent = "移除"; }, 3000); return; }
      clearTimeout(t); T().docs = T().docs.filter(x => x !== d); chunkCache.delete(d.id); syncRemoveDoc(d); renderDocs(); renderTalks(); renderAnswer(); save();
    };
    row.append(l, b); box.appendChild(row);
  });
  const total = T().docs.reduce((a, d) => a + d.text.length, 0);
  prepSummary();
  document.body.classList.toggle("needs-prep", !T().docs.length);
  if(resetOpen) $("#prep").open = false;
}

/* ---------------- predicted questions ---------------- */
async function predict(){
  if(!(await needEngine())){ toast(NO_ENGINE_MSG[engine.why] || errMsg({code:"no_engine"})); return; }
  if(!T().docs.length){ toast("先加入論文，才能預測提問。"); return; }
  const btn = $("#predictBtn"); btn.disabled = true; btn.textContent = "產生中…";
  thinking($("#predList"), "正在閱讀論文並預測提問（約 30–60 秒）…");
  const aud = LANG_NAME[S().audLang] || "English";
  const rl = S().replyLang === "same" ? aud : REPLY[S().replyLang];
  const prompt = "You are preparing a researcher for the Q&A after their academic conference talk.\n\n<talk_title>" + (T().title || "(not given)") + "</talk_title>\n<presenter_notes>\n" + (T().notes || "(none)") + "\n</presenter_notes>\n<paper_materials>\n" + buildContext(T().title + " method results limitation evaluation", 150000) + "\n</paper_materials>\n\n" +
    "Predict the 6 questions this audience is most likely to ask. Mix: methodology, limitations, generalization, comparison with prior work, practical implications, future work. Answers must be grounded in the materials and never invent numbers.\n" +
    "For each question also prepare how to answer it: the strategy, the key points with page numbers, and what to avoid saying.\n" +
    "Reply with only a JSON array of 6 objects: {\"q\": question in " + aud + ", \"q_zh\": Traditional Chinese translation, " +
    "\"type\": a 2-6 character Traditional Chinese label for the kind of question (e.g. 方法, 限制, 泛化, 比較, 應用, 未來), " +
    "\"direction\": one sentence in Traditional Chinese describing how to approach the answer (e.g. 先承認樣本限制，再用兩院差異說明穩健性，最後帶到後續計畫), " +
    "\"points\": an array of 2-3 short Traditional Chinese key points to mention, each ending with its page number like (p.4) taken from the [第 N 頁] markers when available, " +
    "\"avoid\": one short Traditional Chinese line on what not to say or overclaim (empty string if nothing), " +
    "\"a\": a spoken answer in " + rl + " that follows the direction, speakable within 30 seconds (at most 70 English words or 110 Chinese characters), starting with one short polite opening that thanks the asker and ending with one short polite closing, \"a_zh\": Traditional Chinese translation of the answer}.";
  try{
    const arr = await askJson(prompt, "default");
    T().predicted = (Array.isArray(arr) ? arr : []).filter(x => x && x.q).slice(0, 8);
    save();
  }catch(e){ toast(errMsg(e)); }
  btn.disabled = false;
  renderPred();
}
function prepSummary(){
  const t = T(), total = t.docs.reduce((a, d) => a + d.text.length, 0);
  const bits = [];
  if(t.docs.length){ bits.push(t.docs.length + " 份資料 · " + total.toLocaleString() + " 字元"); if(t.predicted.length) bits.push(t.predicted.length + " 題預測"); if(t.notes.trim()) bits.push("有備忘"); }
  $("#prepSummary").textContent = t.docs.length ? "✓ 已準備好：" + bits.join(" · ") : "⚠ 這場還沒有論文，點開加入";
  $("#prepSummary").classList.toggle("warn-text", !t.docs.length);
}
function renderPred(){
  prepSummary();
  const box = $("#predList"); box.textContent = "";
  const list = T().predicted;
  $("#predictBtn").textContent = list.length ? "重新產生" : "產生預測提問";
  const el = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };
  if(list.length && !list.some(p => p.direction)){
    box.appendChild(el("p", "muted", "這批預測是舊版產生的，沒有回答方向。按「重新產生」就會附上方向、要點與注意事項。"));
  }
  list.forEach((p, i) => {
    const d = el("details", "pred");
    const s = el("summary");
    const top = el("div", "pq-top");
    top.append(el("span", "pnum", String(i + 1)));
    if(p.type) top.append(el("span", "ptype", p.type));
    top.append(el("span", "pqz", p.q_zh || p.q));
    s.append(top, el("div", "pq", p.q));
    if(p.direction){ const dir = el("div", "pdir"); dir.append(el("span", "mini", "方向"), document.createTextNode(p.direction)); s.append(dir); }
    d.append(s);
    const body = el("div", "pbody");
    const pts = Array.isArray(p.points) ? p.points.filter(Boolean) : [];
    if(pts.length){
      body.append(el("div", "mini", "回答要點"));
      const ul = el("ul", "source"); pts.forEach(t => ul.append(el("li", "", String(t)))); body.append(ul);
    }
    if(p.a){
      body.append(el("div", "mini", "參考回答"));
      body.append(el("div", "pa", p.a));
      if(p.a_zh) body.append(el("div", "paz", p.a_zh));
    }
    if(p.avoid){ const av = el("div", "pavoid"); av.append(el("span", "badge-avoid", "避免"), document.createTextNode(String(p.avoid))); body.append(av); }
    d.append(body); box.appendChild(d);
  });
}

/* ---------------- settings & wiring ---------------- */
function bindSettings(){
  ["audLang", "replyLang", "length", "speed"].forEach(k => { const el = $("#" + k); el.value = S()[k]; el.onchange = () => { S()[k] = el.value; setMic(); save(); }; });
  $("#skipRefs").checked = S().skipRefs !== false; $("#skipRefs").onchange = e => { S().skipRefs = e.target.checked; save(); };
  $("#autoTranslate").checked = !!S().autoTranslate; $("#autoTranslate").onchange = e => { S().autoTranslate = e.target.checked; save(); };
  renderProvider();
  $("#apiKey").value = curKey(); $("#rememberKey").checked = state.rememberKey;
  $("#modelQuick").value = S().modelQuick; $("#modelQuality").value = S().modelQuality;
  $("#provider").onchange = e => {
    const oldP = prov(), newP = isProvider(e.target.value) ? e.target.value : "openrouter";
    if(oldP === newP) return;
    S().provider = newP;
    const newDef = MODELS[newP];
    let warn = false;
    const mq = $("#modelQuick").value.trim();
    if(!mq || isAnyDefault("quick", mq)){ S().modelQuick = newDef.quick; $("#modelQuick").value = newDef.quick; }
    else if(S().modelQuick !== newDef.quick){ warn = true; }
    const mQ = $("#modelQuality").value.trim();
    if(!mQ || isAnyDefault("quality", mQ)){ S().modelQuality = newDef.quality; $("#modelQuality").value = newDef.quality; }
    else if(S().modelQuality !== newDef.quality){ warn = true; }
    $("#modelWarn").hidden = !warn;
    $("#apiKey").value = curKey();
    $("#testResult").textContent = "";
    if(engine.mode !== "claude" && engine.mode !== "pending"){ engine.mode = curKey() ? "api" : "none"; renderStatus(); renderConn(); if(curKey()) status(""); }
    else renderProvider();
    saveLocal();
  };
  $("#apiKey").oninput = e => {
    state.apiKeys[prov()] = e.target.value.trim();
    if(engine.mode !== "claude" && engine.mode !== "pending"){ engine.mode = curKey() ? "api" : "none"; renderStatus(); renderConn(); if(curKey()) status(""); }
    saveLocal();
  };
  $("#rememberKey").onchange = e => { state.rememberKey = e.target.checked; saveLocal(); };
  $("#modelQuick").oninput = e => { S().modelQuick = e.target.value.trim() || MODELS[prov()].quick; $("#modelWarn").hidden = true; saveLocal(); };
  $("#modelQuality").oninput = e => { S().modelQuality = e.target.value.trim() || MODELS[prov()].quality; $("#modelWarn").hidden = true; saveLocal(); };
  const liveModelEl = $("#geminiLiveModel");
  if(liveModelEl){
    liveModelEl.value = S().geminiLiveModel || "gemini-4-live-translate";
    liveModelEl.oninput = e => { S().geminiLiveModel = e.target.value.trim() || "gemini-4-live-translate"; saveLocal(); };
  }
  const micEng = $("#micEngine");
  if(micEng){
    micEng.value = S().micEngine || "browser";
    micEng.onchange = () => { S().micEngine = micEng.value; setMic(); saveLocal(); };
  }
  const micDev = $("#micDevice");
  if(micDev){
    micDev.onchange = () => { S().micDeviceId = micDev.value; saveLocal(); };
  }
  const refMic = $("#refreshMic");
  if(refMic){
    refMic.onclick = async () => {
      refMic.disabled = true;
      await refreshMicDevices(true);
      refMic.disabled = false;
      toast("已更新麥克風清單");
    };
  }
  if(!IN_VIEWER) refreshMicDevices(false);
}
function bindTalkFields(){
  const t = T();
  $("#talkTitle").value = t.title; $("#talkTitle").oninput = e => { T().title = e.target.value; renderTalks(); save(); };
  $("#venue").value = t.venue; $("#venue").oninput = e => { T().venue = e.target.value; save(); };
  $("#talkDate").value = t.date; $("#talkDate").onchange = e => { T().date = e.target.value; renderTalks(); save(); };
  const sumNotes = () => { const n = T().notes.trim(); $("#notesSum").textContent = n ? n.replace(/\s+/g, " ").slice(0, 28) + (n.length > 28 ? "…" : "") : "選填"; };
  $("#notes").value = t.notes; sumNotes(); $("#notes").oninput = e => { T().notes = e.target.value; sumNotes(); prepSummary(); save(); };
}
let wake = null;
function keepAwake(){
  if(!navigator.wakeLock || wake) return;
  navigator.wakeLock.request("screen").then(w => { wake = w; w.addEventListener("release", () => { wake = null; }); }).catch(() => {});
}
function bind(){
  $("#listen").onclick = startMic;
  $("#stop").onclick = () => { stopMic(); if(q().value.trim()) status("已停止收音。確認問題後按「根據論文回答」。"); };
  $("#translate").onclick = translateNow;
  $("#respond").onclick = answerNow;
  $("#sendBtn").onclick = answerNow;
  $("#hintToggle").onclick = () => {
    const row = $("#hintRow"), open = row.hidden;
    row.hidden = !open; $("#hintToggle").setAttribute("aria-expanded", String(open));
    if(open) $("#hintInput").focus();
  };
  q().addEventListener("input", grow);
  if(COARSE){
    q().addEventListener("focus", () => document.body.classList.add("typing"));
    q().addEventListener("blur", () => setTimeout(() => { if(document.activeElement !== q()) document.body.classList.remove("typing"); }, 150));
  }
  $("#newQ").onclick = newQuestion;
  $("#retryT").onclick = () => { const it = view(); if(!it.example) runTranslate(it); };
  $("#statusPill").onclick = () => { $("#settingsCard").open = true; $("#settingsCard").scrollIntoView({behavior:"smooth", block:"start"}); };
  q().addEventListener("input", () => {
    const v = q().value.trim();
    if(!v){ if(cur && (cur.zh || cur.answer)){ cur = null; viewing = null; renderAll(); } return; }
    renderAnswer();
    scheduleAuto(1500);
  });
  q().addEventListener("keydown", e => {
    if(e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
    if(e.ctrlKey || e.metaKey || (COARSE && !e.shiftKey)){ e.preventDefault(); answerNow(); }
  });
  $("#stopA").onclick = () => { const c = ctls.get(view().id); if(c){ c.a && c.a.abort(); c.t && c.t.abort(); } };
  $("#copy").onclick = () => {
    const txt = view().answer || "";
    if(!txt){ status("還沒有可以複製的回答。"); return; }
    try{ navigator.clipboard.writeText(txt).then(() => toast("已複製回答")).catch(sel); }catch(e){ sel(); }
    function sel(){ const r = document.createRange(); r.selectNodeContents($("#answer")); const s = getSelection(); s.removeAllRanges(); s.addRange(r); toast("已選取回答，長按或按 Ctrl+C 複製"); }
  };
  $("#fsUp").onclick = () => { S().fontSize = Math.min(40, S().fontSize + 2); applyFont(); saveLocal(); };
  $("#fsDown").onclick = () => { S().fontSize = Math.max(16, S().fontSize - 2); applyFont(); saveLocal(); };
  const re = mod => { const it = view(); if(it.example || noEngine()) return; runAnswer(it, mod); };
  $("#reShort").onclick = () => re({length:"brief"});
  $("#reLong").onclick = () => re({length:"standard"});
  $("#reAgain").onclick = () => re({again:true});
  $("#reHint").onclick = () => { const h = $("#hintInput").value.trim(); if(!h){ $("#hintInput").focus(); return; } re({hint:h}); $("#hintInput").value = ""; $("#hintRow").hidden = true; $("#hintToggle").setAttribute("aria-expanded", "false"); };
  $("#hintInput").addEventListener("keydown", e => { if(e.key === "Enter" && !e.isComposing){ e.preventDefault(); $("#reHint").click(); } });
  let armed = false, at;
  $("#clearHist").onclick = () => {
    const b = $("#clearHist");
    if(!armed){ armed = true; b.textContent = "確定清除？"; at = setTimeout(() => { armed = false; b.textContent = "清除紀錄"; }, 3000); return; }
    clearTimeout(at); armed = false; b.textContent = "清除紀錄";
    T().history = []; cur = null; viewing = null; qaStart = null; renderAll(); renderTalks(); save();
  };
  const drop = $("#drop"), fi = $("#fileInput");
  drop.onclick = () => fi.click();
  drop.onkeydown = e => { if(e.key === "Enter" || e.key === " "){ e.preventDefault(); fi.click(); } };
  fi.onchange = () => { if(fi.files.length) importFiles([...fi.files]); fi.value = ""; };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove("over"); if(e.dataTransfer.files.length) importFiles([...e.dataTransfer.files]); };
  $("#pasteAdd").onclick = () => {
    const t = tidy($("#pasteText").value);
    if(t.length < 10){ $("#pasteText").focus(); return; }
    const d = { id:newId(), name:$("#pasteName").value.trim() || "貼上的文字", text:t, pages:null };
    T().docs.push(d); syncAddDoc(d);
    $("#pasteText").value = ""; $("#pasteName").value = ""; renderDocs(); renderTalks(); renderAnswer(); save(); toast("已加入資料");
  };
  $("#predictBtn").onclick = predict;
  $("#talkSelect").onchange = e => switchTalk(e.target.value);
  $("#addTalk").onclick = addTalk;
  $("#exportBtn").onclick = exportRecord;
  let delArmedId = null, delT;
  const resetDelArm = () => {
    clearTimeout(delT); delArmedId = null;
    $("#delTalk").textContent = "刪除這場報告";
    $("#delTalk").classList.remove("live");
    if($("#delTalkTop")){ $("#delTalkTop").textContent = "刪除"; $("#delTalkTop").classList.remove("live"); }
  };
  const confirmDeleteTalk = btn => {
    const t = T();
    if(!t) return;
    const name = t.title || "未命名報告";
    if(!IN_VIEWER && typeof window.confirm === "function"){
      if(window.confirm("確定要刪除「" + name + "」與它的所有論文、預測提問與問答紀錄嗎？")){
        resetDelArm();
        deleteTalk();
      }
      return;
    }
    if(delArmedId !== t.id){
      resetDelArm();
      delArmedId = t.id;
      btn.textContent = "再按一次確認刪除";
      btn.classList.add("live");
      toast("再按一次即可刪除「" + name + "」");
      delT = setTimeout(resetDelArm, 8000);
      return;
    }
    resetDelArm();
    deleteTalk();
  };
  $("#delTalk").onclick = () => confirmDeleteTalk($("#delTalk"));
  if($("#delTalkTop")) $("#delTalkTop").onclick = () => confirmDeleteTalk($("#delTalkTop"));
  $("#testBtn").onclick = async () => {
    const r = $("#testResult"); r.className = "muted"; r.textContent = "測試中…";
    if(!(await needEngine())){ r.textContent = NO_ENGINE_MSG[engine.why] || "請先選擇 AI 供應商並輸入金鑰。"; return; }
    try{ await ask("Reply with exactly: OK", {tier:"quick"}); r.className = "ok-text"; r.textContent = "連線正常，可以上台了。"; }
    catch(e){ r.textContent = errMsg(e); }
  };
  document.addEventListener("pointerdown", keepAwake, { once:true });
  document.addEventListener("visibilitychange", () => { if(document.visibilityState === "visible") keepAwake(); });
}

/* ---------------- boot ---------------- */
load(); applyFont(); bindSettings(); bind(); setMic();
const firstUse = !state.talks.some(t => t.history.some(h => h.raw));
$("#evidWrap").open = !PHONE();
if(!MIC_WORKS){
  $("#micRow").hidden = true; $("#micState").hidden = true;
  if(firstUse) status(IN_VIEWER
    ? (COARSE ? "點輸入框，按鍵盤上的麥克風聽寫。對方停頓時中文會自動出現，問完按「回答 ↗」。"
              : "可用系統聽寫輸入問題：Windows 按 Win + H、Mac 按兩下 Fn。停頓時中文會自動出現。")
    : "這個瀏覽器不支援語音辨識，請直接輸入問題。");
} else if(firstUse) status("按「開始聽" + (LANG_ZH[S().audLang] || "") + "」收音，或直接輸入問題。");
refreshTalk(true);
engineReady = initEngine();
initCloud();
})();
