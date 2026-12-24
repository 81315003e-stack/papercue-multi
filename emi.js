/*
 * PaperCue EMI · 課程雙語即時字幕 — app logic
 *
 * Shares API keys with index.html via localStorage["podium.v1"].
 * Stores EMI courses, lecture slides, glossaries, and bilingual subtitle segments
 * in localStorage["podium.emi.v1"].
 */
(() => {
"use strict";
const $ = s => document.querySelector(s);
const AudioCore = window.PaperCueAudio;
const SHARED_LS = "podium.v1";
const EMI_LS = "podium.emi.v1";
const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
const PDFW  = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
const MAMMOTH = "https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js";
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

const TEXT_MODELS = {
  gemini:     "gemini-3.5-flash-lite",
  openrouter: "anthropic/claude-haiku-5.5",
  anthropic:  "claude-haiku-5-5",
  openai:     "gpt-5.6-luna"
};
const PLACEHOLDERS = {
  gemini: "AIza...", openrouter: "sk-or-...", anthropic: "sk-ant-...", openai: "sk-..."
};
const LANG_NAMES = {
  "en-US":"English", "ja-JP":"Japanese", "ko-KR":"Korean", "de-DE":"German",
  "fr-FR":"French", "es-ES":"Spanish", "zh-TW":"Mandarin Chinese"
};

const DEF_SETTINGS = {
  emiEngine: "gemini-vad",
  micDeviceId: "default",
  audLang: "en-US",
  vadSens: 0.015,
  vadSilence: 1400,
  vadMaxSec: 15000,
  provider: "gemini",
  geminiAudioModel: "gemini-3.5-flash-lite",
  geminiLiveModel: "gemini-4-live-translate",
  textModel: "",
  fontSize: 18,
  showOrig: true
};

let apiKeys = { openrouter:"", openai:"", gemini:"", anthropic:"" };
let rememberKey = true;
let state = { courses:[], activeId:null, settings:{ ...DEF_SETTINGS } };

const S = () => state.settings;
const C = () => state.courses.find(c => c.id === state.activeId) || state.courses[0];
function newId(){ return Math.random().toString(36).slice(2, 10); }
function newCourse(o){
  return Object.assign({
    id: newId(), title:"", instructor:"", date: new Date().toISOString().slice(0, 10),
    docs:[], customTerms:"", segments:[], created: Date.now()
  }, o || {});
}

/* ---------------- storage (shared keys + EMI courses) ---------------- */
function loadSharedKeys(){
  try{
    const raw = localStorage.getItem(SHARED_LS);
    if(!raw) return;
    const p = JSON.parse(raw);
    if(p && p.apiKeys) apiKeys = { ...apiKeys, ...p.apiKeys };
    if(typeof p.rememberKey === "boolean") rememberKey = p.rememberKey;
  }catch(e){}
}
function saveSharedKeys(){
  try{
    const raw = localStorage.getItem(SHARED_LS);
    const p = raw ? JSON.parse(raw) : {};
    p.apiKeys = rememberKey ? { ...apiKeys } : { openrouter:"", openai:"", gemini:"", anthropic:"" };
    p.rememberKey = rememberKey;
    localStorage.setItem(SHARED_LS, JSON.stringify(p));
  }catch(e){}
}
function loadEmi(){
  loadSharedKeys();
  try{
    const raw = localStorage.getItem(EMI_LS);
    if(raw){
      const d = JSON.parse(raw);
      state = { ...state, ...d, settings: { ...DEF_SETTINGS, ...(d.settings || {}) } };
    }
  }catch(e){}
  if(!Array.isArray(state.courses) || !state.courses.length) state.courses = [newCourse()];
  state.courses.forEach(c => {
    c.docs = Array.isArray(c.docs) ? c.docs : [];
    c.segments = Array.isArray(c.segments) ? c.segments : [];
    c.customTerms = c.customTerms || "";
  });
  if(!state.courses.some(c => c.id === state.activeId)) state.activeId = state.courses[0].id;
}
let saveWarned = false;
function saveEmi(){
  try{
    localStorage.setItem(EMI_LS, JSON.stringify(state));
  }catch(e){
    if(!saveWarned){ saveWarned = true; toast("本機儲存空間已滿，建議匯出並清除舊課程紀錄。"); }
  }
}

let toastT;
function toast(msg){ const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 4200); }
function status(msg, alert){ const s = $("#status"); s.textContent = msg || ""; s.classList.toggle("alert", !!alert); }

/* ---------------- glossary & context ---------------- */
function getGlossaryList(){
  const c = C();
  const custom = (c.customTerms || "").split(/[,，\n;；]+/).map(s => s.trim()).filter(Boolean);
  const auto = AudioCore ? AudioCore.extractGlossaryTerms(c.docs, 50) : [];
  const seen = new Set(), out = [];
  for(const t of custom.concat(auto)){
    const k = t.toLowerCase();
    if(!seen.has(k)){ seen.add(k); out.push(t); }
  }
  return { custom, auto, all: out.slice(0, 70) };
}
function recentContext(){
  const segs = C().segments.filter(s => s.status === "done" && (s.orig || s.zh)).slice(-2);
  if(!segs.length) return "";
  return segs.map(s => "EN: " + (s.orig || "") + "\nZH: " + (s.zh || "")).join("\n---\n");
}
function parseBilingualTags(text){
  const t = (text || "").trim();
  if(!t || /\[SILENCE\]/i.test(t)) return { silence:true, orig:"", zh:"" };
  const om = t.match(/<ORIG>([\s\S]*?)(?:<\/ORIG>|<ZH>|$)/i);
  const zm = t.match(/<ZH>([\s\S]*?)(?:<\/ZH>|$)/i);
  if(om || zm){
    return {
      silence: false,
      orig: (om ? om[1] : "").trim(),
      zh: (zm ? zm[1] : "").trim()
    };
  }
  return { silence:false, orig:"", zh:t };
}

/* ---------------- API calls ---------------- */
async function callGeminiAudio(wavBase64){
  const key = (apiKeys.gemini || "").trim();
  if(!key) throw new Error("缺少 Google Gemini API 金鑰（AIza...）。");
  const model = (S().geminiAudioModel || "gemini-3.5-flash-lite").trim();
  const lang = LANG_NAMES[S().audLang] || "English";
  const g = getGlossaryList().all;
  const ctx = recentContext();
  const prompt = [
    "You are a live bilingual captioner for a university EMI lecture.",
    "Listen to the attached audio clip spoken in " + lang + ".",
    "Task:",
    "1. Transcribe the spoken content accurately, fixing academic terminology using the course glossary if relevant.",
    "2. Translate it into natural, clear Traditional Chinese (Taiwan academic usage).",
    "3. If the audio contains only silence, breathing, coughs, or unintelligible background noise with no speech, reply with exactly: [SILENCE]",
    C().title ? ("Course: " + C().title) : "",
    g.length ? ("Course glossary / key terms: " + g.join(", ")) : "",
    ctx ? ("Previous 1-2 sentences for continuity (do NOT repeat them):\n" + ctx) : "",
    "Output format (use these exact tags, no markdown fences):",
    "<ORIG>transcribed original speech</ORIG>",
    "<ZH>Traditional Chinese translation</ZH>"
  ].filter(Boolean).join("\n");

  const url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{
        role: "user",
        parts: [
          { text: prompt },
          { inlineData: { mimeType: "audio/wav", data: wavBase64 } }
        ]
      }],
      generationConfig: { maxOutputTokens: 1200, temperature: 0.1 }
    })
  });
  const data = await res.json().catch(() => null);
  if(!res.ok){
    const msg = (data && data.error && data.error.message) || ("HTTP " + res.status);
    throw new Error(msg);
  }
  const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
  let text = "";
  if(Array.isArray(parts)){
    for(const p of parts) if(p && p.thought !== true && typeof p.text === "string") text += p.text;
  }
  return parseBilingualTags(text);
}

async function callTextTranslate(rawSpeech){
  const p = S().provider || "gemini";
  const key = (apiKeys[p] || "").trim();
  if(!key) throw new Error("缺少 " + p + " 的 API 金鑰。");
  const model = (S().textModel || "").trim() || TEXT_MODELS[p];
  const lang = LANG_NAMES[S().audLang] || "English";
  const g = getGlossaryList().all;
  const ctx = recentContext();
  const prompt = [
    "Clean up and translate this " + lang + " university lecture speech recognition snippet into Traditional Chinese (Taiwan academic usage).",
    C().title ? ("Course: " + C().title) : "",
    g.length ? ("Course glossary / key terms: " + g.join(", ")) : "",
    ctx ? ("Previous sentences for context (do NOT repeat):\n" + ctx) : "",
    "Spoken snippet:\n" + rawSpeech,
    "Reply ONLY in this exact format:",
    "<ORIG>cleaned original sentence</ORIG>",
    "<ZH>Traditional Chinese translation</ZH>"
  ].filter(Boolean).join("\n");

  let url, headers, body;
  if(p === "gemini"){
    url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
    headers = { "Content-Type":"application/json", "x-goog-api-key":key };
    body = { contents:[{ role:"user", parts:[{ text:prompt }] }], generationConfig:{ maxOutputTokens:1000, temperature:0.1 } };
  }else if(p === "anthropic"){
    url = "https://api.anthropic.com/v1/messages";
    headers = { "content-type":"application/json", "x-api-key":key, "anthropic-version":"2023-06-01", "anthropic-dangerous-direct-browser-access":"true" };
    body = { model, max_tokens:1000, messages:[{ role:"user", content:prompt }] };
  }else if(p === "openai"){
    url = "https://api.openai.com/v1/chat/completions";
    headers = { "Content-Type":"application/json", "Authorization":"Bearer " + key };
    body = { model, max_completion_tokens:1000, messages:[{ role:"user", content:prompt }] };
  }else{
    url = "https://openrouter.ai/api/v1/chat/completions";
    headers = { "Content-Type":"application/json", "Authorization":"Bearer " + key, "X-Title":"PaperCue EMI" };
    if(location.origin) headers["HTTP-Referer"] = location.origin;
    body = { model, max_tokens:1000, messages:[{ role:"user", content:prompt }] };
  }
  const res = await fetch(url, { method:"POST", headers, body:JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if(!res.ok){
    const msg = (data && data.error && (data.error.message || data.error)) || ("HTTP " + res.status);
    throw new Error(String(msg));
  }
  let text = "";
  if(p === "gemini"){
    const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
    if(Array.isArray(parts)) for(const pt of parts) if(pt && pt.thought !== true && typeof pt.text === "string") text += pt.text;
  }else if(p === "anthropic"){
    const blocks = data && data.content;
    if(Array.isArray(blocks)) for(const b of blocks) if(b && b.type === "text") text += b.text;
  }else{
    text = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
  }
  return parseBilingualTags(text);
}

/* ---------------- recording & engines ---------------- */
let recording = false, sessionStartMs = 0, timerInt = null;
let mic = null, vad = null, liveSess = null, srRec = null;
let srBuffer = "", srTimer = null;
const retryWavMap = new Map(); // keeps recent WAV base64 in memory for one-click retry (not persisted)

function updateVu(rms){
  const bar = $("#vuBar"), meter = $("#vuMeter"), txt = $("#vuText");
  const pct = Math.min(100, Math.round(rms * 380));
  bar.style.width = pct + "%";
  meter.classList.toggle("voice", rms >= Number(S().vadSens) && rms < 0.25);
  meter.classList.toggle("hot", rms >= 0.25);
  txt.textContent = rms > 0.001 ? (pct + "%") : "—";
}
function setRecUi(){
  const eng = S().emiEngine;
  $("#startBtn").disabled = recording;
  $("#startBtn").classList.toggle("live", recording);
  $("#startBtn").textContent = recording ? "● 聽課收音中…" : "● 開始聽課";
  $("#stopBtn").disabled = !recording;
  $("#flushBtn").disabled = !recording || eng === "gemini-live";
  $("#emiEngine").disabled = recording;
  $("#micDevice").disabled = recording;
  $("#micState").textContent = recording ? (eng === "gemini-live" ? "⚡ Live 串流中" : "● 收音分段中") : "尚未收音";
  $("#micState").classList.toggle("rec", recording);
}
function startTimer(){
  clearInterval(timerInt);
  timerInt = setInterval(() => {
    if(!recording || !sessionStartMs) return;
    $("#timer").textContent = AudioCore.formatClock(Date.now() - sessionStartMs);
  }, 1000);
}
function stopTimer(){ clearInterval(timerInt); timerInt = null; }

function currentOffsetMs(){
  const segs = C().segments;
  const base = segs.length ? Math.max(...segs.map(s => s.endMs || 0)) : 0;
  return sessionStartMs ? (Date.now() - sessionStartMs) : base;
}

async function processWavSegment(segData){
  const wavBytes = AudioCore.encodeWav16k(segData.pcm);
  const wavBase64 = AudioCore.uint8ToBase64(wavBytes);
  const seg = {
    id: newId(),
    startMs: segData.startOffsetMs,
    endMs: segData.endOffsetMs,
    orig: "",
    zh: "",
    status: "pending",
    err: ""
  };
  retryWavMap.set(seg.id, wavBase64);
  if(retryWavMap.size > 20){ const firstKey = retryWavMap.keys().next().value; retryWavMap.delete(firstKey); }
  C().segments.push(seg);
  renderStream(true);
  await runWavTranslate(seg, wavBase64);
}

async function runWavTranslate(seg, wavBase64){
  seg.status = "pending"; seg.err = "";
  renderStream(false);
  try{
    const r = await callGeminiAudio(wavBase64);
    if(r.silence || (!r.orig && !r.zh)){
      C().segments = C().segments.filter(x => x.id !== seg.id);
      retryWavMap.delete(seg.id);
      renderStream(false);
      return;
    }
    seg.orig = r.orig;
    seg.zh = r.zh;
    seg.status = "done";
    retryWavMap.delete(seg.id);
    saveEmi();
    renderStream(true);
  }catch(err){
    seg.status = "error";
    seg.err = err && err.message ? err.message : String(err);
    renderStream(false);
  }
}

async function processBrowserText(rawText, startMs, endMs){
  const clean = (rawText || "").trim();
  if(clean.length < 3) return;
  const seg = { id:newId(), startMs, endMs, orig:clean, zh:"", status:"pending", err:"" };
  C().segments.push(seg);
  renderStream(true);
  try{
    const r = await callTextTranslate(clean);
    seg.orig = r.orig || clean;
    seg.zh = r.zh || "";
    seg.status = "done";
    saveEmi();
    renderStream(true);
  }catch(err){
    seg.status = "error";
    seg.err = err && err.message ? err.message : String(err);
    renderStream(false);
  }
}

async function startLecture(){
  const eng = S().emiEngine;
  if((eng === "gemini-vad" || eng === "gemini-live") && !(apiKeys.gemini || "").trim()){
    status("此模式需要 Google Gemini API 金鑰（AIza...）。請展開下方「設定」貼上金鑰，或改選瀏覽器辨識模式。", true);
    $("#settingsCard").open = true;
    return;
  }
  if(eng === "browser-llm"){
    if(S().micDeviceId === "__display__"){
      status("「擷取分頁／系統聲音」需搭配「🎯 Gemini 音訊分段直翻」或「⚡ Gemini Live 串流」，請先切換左側引擎。", true);
      return;
    }
    if(!SR){ status("此瀏覽器不支援內建語音辨識，請改用「Gemini 音訊分段直翻」或 Chrome／Safari。", true); return; }
    if(!(apiKeys[S().provider] || "").trim()){
      status("請先在下方「設定」貼上 " + S().provider + " 的 API 金鑰。", true);
      $("#settingsCard").open = true;
      return;
    }
  }

  const prevEnd = C().segments.length ? Math.max(...C().segments.map(s => s.endMs || 0)) : 0;
  sessionStartMs = Date.now() - prevEnd;
  recording = true;
  setRecUi();
  startTimer();
  keepAwake();
  const isDisplay = S().micDeviceId === "__display__";
  status(isDisplay
    ? "請在跳出的視窗選擇 Google Meet／Zoom 分頁（或整個螢幕），並勾選「分享分頁音訊 / 分享系統音訊」…"
    : "正在啟動麥克風…");

  try{
    if(eng === "gemini-vad"){
      vad = new AudioCore.VadSegmenter({
        rmsThreshold: Number(S().vadSens) || 0.015,
        silenceMs: Number(S().vadSilence) || 1400,
        minSpeechMs: 750,
        maxSegmentMs: Number(S().vadMaxSec) || 15000,
        preRollMs: 350,
        sessionStartMs
      });
      mic = new AudioCore.MicCapture({
        deviceId: S().micDeviceId || "default",
        packetMs: 100,
        onLevel: rms => updateVu(rms),
        onPcm: (pcm, rms, nowMs) => {
          if(!vad) return;
          const emitted = vad.push(pcm, rms, nowMs);
          if(emitted) processWavSegment(emitted);
        },
        onEnded: () => { stopLecture(); status("分頁／系統聲音分享已結束。"); }
      });
      const label = await mic.start();
      if(!isDisplay) refreshMicDevices(false);
      status("🎯 EMI 分段聽譯中" + (label ? ("（" + label + "）") : "") + "。講者停頓時會自動出雙語字幕，安靜時不耗 API 額度。");
    }else if(eng === "gemini-live"){
      const glossary = getGlossaryList().all.join(", ");
      let curOrig = "", curZh = "", turnStart = currentOffsetMs();
      mic = new AudioCore.MicCapture({
        deviceId: S().micDeviceId || "default",
        packetMs: 100,
        onLevel: rms => updateVu(rms),
        onPcm: pcm => { if(liveSess) liveSess.sendPcm16k(pcm); },
        onEnded: () => { stopLecture(); status("分頁／系統聲音分享已結束。"); }
      });
      const label = await mic.start();
      liveSess = new AudioCore.GeminiLiveSession({
        apiKey: apiKeys.gemini.trim(),
        model: S().geminiLiveModel || "gemini-4-live-translate",
        targetLang: "zh-TW",
        glossary,
        onInput: chunk => {
          if(!curOrig && !curZh) turnStart = currentOffsetMs();
          curOrig += chunk;
          $("#interim").textContent = (curZh || curOrig).trim();
        },
        onOutput: chunk => {
          if(!curOrig && !curZh) turnStart = currentOffsetMs();
          curZh += chunk;
          $("#interim").textContent = curZh.trim();
        },
        onTurnComplete: () => {
          const orig = curOrig.trim(), zh = curZh.trim();
          curOrig = ""; curZh = ""; $("#interim").textContent = "";
          if(orig || zh){
            C().segments.push({ id:newId(), startMs:turnStart, endMs:currentOffsetMs(), orig, zh, status:"done", err:"" });
            saveEmi();
            renderStream(true);
          }
        },
        onGoAway: () => status("Gemini Live 連線即將屆滿，請按停止後再重新開始聽課。", true),
        onError: msg => { status("Gemini Live 錯誤：" + msg, true); stopLecture(); },
        onClose: () => { if(recording){ stopLecture(); status("Gemini Live 連線已關閉。"); } }
      });
      await liveSess.connect();
      if(!isDisplay) refreshMicDevices(false);
      status("⚡ Gemini Live 超低延遲串流中" + (label ? ("（" + label + "）") : "") + "。");
    }else{
      srBuffer = "";
      let segStart = currentOffsetMs();
      srRec = new SR();
      srRec.lang = S().audLang;
      srRec.continuous = true;
      srRec.interimResults = true;
      const flushSr = () => {
        clearTimeout(srTimer);
        const text = srBuffer.trim();
        srBuffer = "";
        if(text){
          const end = currentOffsetMs();
          processBrowserText(text, segStart, end);
          segStart = end;
        }
      };
      srRec.onstart = () => status("瀏覽器語音辨識中，停頓時會自動送文字模型翻譯。");
      srRec.onresult = e => {
        let interim = "", fin = "";
        for(let i = e.resultIndex; i < e.results.length; i++){
          const r = e.results[i];
          if(r.isFinal) fin += r[0].transcript + " ";
          else interim += r[0].transcript;
        }
        if(fin){
          if(!srBuffer) segStart = currentOffsetMs();
          srBuffer = (srBuffer + " " + fin).trim();
          clearTimeout(srTimer);
          if(srBuffer.length > 220) flushSr();
          else srTimer = setTimeout(flushSr, Number(S().vadSilence) || 1400);
        }
        $("#interim").textContent = (srBuffer + " " + interim).trim();
      };
      srRec.onerror = e => {
        if(["not-allowed", "service-not-allowed", "audio-capture"].includes(e.error)){
          stopLecture();
          status("無法使用麥克風，請在瀏覽器允許麥克風權限。", true);
        }
      };
      srRec.onend = () => {
        if(recording){ try{ srRec.start(); return; }catch(err){} }
      };
      srRec._flushNow = flushSr;
      srRec.start();
    }
  }catch(err){
    stopLecture();
    status("無法開始收音：" + (err && err.message ? err.message : String(err)), true);
  }
}

function stopLecture(){
  if(vad){
    const rem = vad.flush(Date.now());
    if(rem) processWavSegment(rem);
    vad = null;
  }
  if(srRec && srRec._flushNow){ try{ srRec._flushNow(); }catch(e){} }
  recording = false;
  stopTimer();
  if(mic){ try{ mic.stop(); }catch(e){} mic = null; }
  if(liveSess){ try{ liveSess.sendAudioStreamEnd(); liveSess.close(); }catch(e){} liveSess = null; }
  if(srRec){ try{ srRec.stop(); }catch(e){} srRec = null; }
  clearTimeout(srTimer);
  $("#interim").textContent = "";
  updateVu(0);
  setRecUi();
  status("已停止收音。可搜尋字幕或匯出 Markdown / SRT / WebVTT。");
}

/* ---------------- rendering ---------------- */
let autoFollow = true;
function appendHighlighted(parent, text, query){
  if(!query){ parent.textContent = text; return; }
  const lower = text.toLowerCase(), q = query.toLowerCase();
  let pos = 0, idx;
  while((idx = lower.indexOf(q, pos)) >= 0){
    if(idx > pos) parent.appendChild(document.createTextNode(text.slice(pos, idx)));
    const mark = document.createElement("mark");
    mark.textContent = text.slice(idx, idx + query.length);
    parent.appendChild(mark);
    pos = idx + query.length;
  }
  if(pos < text.length) parent.appendChild(document.createTextNode(text.slice(pos)));
}

function renderStream(shouldScroll){
  const list = $("#streamList");
  const q = ($("#searchInput").value || "").trim();
  const all = C().segments;
  const filtered = q
    ? all.filter(s => (s.zh || "").toLowerCase().includes(q.toLowerCase()) || (s.orig || "").toLowerCase().includes(q.toLowerCase()))
    : all;

  $("#segStats").textContent = q ? (filtered.length + " / " + all.length + " 段") : (all.length + " 段");
  list.textContent = "";

  if(!filtered.length){
    const emp = document.createElement("div");
    emp.className = "empty";
    emp.textContent = all.length ? "找不到符合關鍵字的字幕段落。" : "按下「開始聽課」後，老師講話的雙語字幕會即時出現在這裡。建議先在下方「課前講義與專有名詞」匯入投影片 PDF。";
    list.appendChild(emp);
    return;
  }

  const showOrig = S().showOrig !== false;
  filtered.forEach(seg => {
    const card = document.createElement("article");
    card.className = "seg" + (seg.status === "pending" ? " pending" : "") + (seg.status === "error" ? " error" : "");

    const head = document.createElement("div");
    head.className = "seg-head";
    const time = document.createElement("span");
    time.className = "seg-time";
    time.textContent = AudioCore.formatClock(seg.startMs) + " – " + AudioCore.formatClock(seg.endMs);
    head.appendChild(time);

    const btns = document.createElement("div");
    btns.className = "row";
    btns.style.gap = "4px";
    if(seg.status === "error" && retryWavMap.has(seg.id)){
      const rb = document.createElement("button");
      rb.type = "button"; rb.className = "btn small"; rb.textContent = "重試";
      rb.onclick = () => runWavTranslate(seg, retryWavMap.get(seg.id));
      btns.appendChild(rb);
    }
    if(seg.status === "done"){
      const cb = document.createElement("button");
      cb.type = "button"; cb.className = "btn small"; cb.textContent = "複製";
      cb.onclick = () => {
        const txt = [seg.zh, seg.orig].filter(Boolean).join("\n");
        navigator.clipboard && navigator.clipboard.writeText(txt).then(() => toast("已複製此段字幕")).catch(() => {});
      };
      btns.appendChild(cb);
    }
    head.appendChild(btns);
    card.appendChild(head);

    if(seg.status === "pending"){
      const th = document.createElement("div");
      th.className = "thinking";
      th.innerHTML = '<span class="dots"><i></i><i></i><i></i></span><span>正在聽寫與翻譯此段…</span>';
      card.appendChild(th);
    }else if(seg.status === "error"){
      const er = document.createElement("div");
      er.className = "err";
      er.style.marginTop = "0";
      er.textContent = "翻譯失敗：" + (seg.err || "未知錯誤");
      card.appendChild(er);
    }else{
      if(seg.zh){
        const zhEl = document.createElement("div");
        zhEl.className = "seg-zh";
        appendHighlighted(zhEl, seg.zh, q);
        card.appendChild(zhEl);
      }
      if(showOrig && seg.orig){
        const origEl = document.createElement("div");
        origEl.className = "seg-orig";
        appendHighlighted(origEl, seg.orig, q);
        card.appendChild(origEl);
      }
    }
    list.appendChild(card);
  });

  if(shouldScroll && autoFollow && !q){
    list.scrollTop = list.scrollHeight;
  }
}

function renderStatus(){
  const p = $("#statusPill"), t = $("#statusText");
  p.classList.remove("ok", "warn");
  const eng = S().emiEngine;
  const hasGemini = !!(apiKeys.gemini || "").trim();
  const hasProv = !!(apiKeys[S().provider] || "").trim();
  if((eng === "gemini-vad" || eng === "gemini-live") && hasGemini){
    p.classList.add("ok"); t.textContent = "Gemini 金鑰就緒";
  }else if(eng === "browser-llm" && hasProv){
    p.classList.add("ok"); t.textContent = S().provider + " 金鑰就緒";
  }else{
    p.classList.add("warn"); t.textContent = "需要 API 金鑰";
  }
}

function renderCourses(){
  const sel = $("#courseSelect");
  sel.textContent = "";
  state.courses.forEach((c, i) => {
    const o = document.createElement("option");
    o.value = c.id;
    o.textContent = (c.title.trim() || ("未命名課程 " + (i + 1))) + (c.segments.length ? ("（" + c.segments.length + " 段）") : "");
    sel.appendChild(o);
  });
  sel.value = C().id;
  $("#courseCount").textContent = state.courses.length + " 門課程";
}

function renderDocs(){
  const box = $("#docs");
  box.textContent = "";
  const c = C();
  c.docs.forEach(d => {
    const row = document.createElement("div"); row.className = "doc";
    const l = document.createElement("div"); l.style.minWidth = "0";
    const n = document.createElement("div"); n.className = "doc-name"; n.textContent = d.name;
    const m = document.createElement("div"); m.className = "doc-meta";
    m.textContent = (d.pages ? (d.pages + " 頁 · ") : "") + d.text.length.toLocaleString() + " 字元";
    l.append(n, m);
    const b = document.createElement("button"); b.type = "button"; b.className = "btn small danger"; b.textContent = "移除";
    b.onclick = () => { c.docs = c.docs.filter(x => x !== d); saveEmi(); renderDocs(); };
    row.append(l, b);
    box.appendChild(row);
  });
  const g = getGlossaryList();
  $("#prepSummary").textContent = c.docs.length || g.all.length
    ? ("✓ " + c.docs.length + " 份講義 · " + g.all.length + " 個專有名詞將用於校正")
    : "尚未匯入講義（匯入投影片可大幅提升專業術語辨識準確度）";
  const wrap = $("#autoGlossaryWrap"), tags = $("#autoGlossary");
  tags.textContent = "";
  if(g.auto.length){
    wrap.hidden = false;
    g.auto.slice(0, 30).forEach(term => {
      const sp = document.createElement("span");
      sp.className = "glossary-tag"; sp.textContent = term;
      tags.appendChild(sp);
    });
  }else{
    wrap.hidden = true;
  }
}

function bindCourseFields(){
  const c = C();
  $("#courseTitle").value = c.title;
  $("#instructor").value = c.instructor;
  $("#courseDate").value = c.date;
  $("#customTerms").value = c.customTerms;
  renderDocs();
  renderStream(true);
}

/* ---------------- file import (PDF / DOCX / TXT) ---------------- */
function loadScript(src){
  return new Promise((res, rej) => {
    if(document.querySelector('script[src="' + src + '"]')){ res(); return; }
    const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("load")); document.head.appendChild(s);
  });
}
function tidy(t){ return t.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim(); }
async function readPdf(file, onPage){
  await loadScript(PDFJS); await loadScript(PDFW);
  const lib = window.pdfjsLib; lib.GlobalWorkerOptions.workerSrc = PDFW;
  const pdf = await lib.getDocument({ data:new Uint8Array(await file.arrayBuffer()), isEvalSupported:false }).promise;
  const out = [];
  for(let p = 1; p <= pdf.numPages; p++){
    const tc = await (await pdf.getPage(p)).getTextContent();
    let s = ""; for(const it of tc.items) s += it.str + (it.hasEOL ? "\n" : " ");
    out.push("[第 " + p + " 頁]\n" + s);
    onPage && onPage(p, pdf.numPages);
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
      if(!r.text || r.text.length < 20){ toast(f.name + " 讀不到文字。掃描型 PDF 請改貼上文字。"); continue; }
      C().docs.push({ id:newId(), name:f.name, text:r.text.slice(0, 120000), pages:r.pages });
    }catch(e){ toast(f.name + " 讀取失敗。"); }
  }
  st.hidden = true;
  saveEmi(); renderDocs(); renderCourses();
}

/* ---------------- export helpers ---------------- */
function downloadFile(filename, content, mime){
  const blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
function safeBaseName(){
  const base = (C().title || "emi-lecture").trim().replace(/[\\/:*?"<>|]+/g, "_").slice(0, 50);
  return base + "-" + (C().date || new Date().toISOString().slice(0, 10));
}

/* ---------------- mic list & wake lock ---------------- */
async function refreshMicDevices(requestPerm){
  const sel = $("#micDevice");
  if(!sel || !AudioCore) return;
  const devs = await AudioCore.listAudioInputs(requestPerm);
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
let wake = null;
function keepAwake(){
  if(!navigator.wakeLock || wake) return;
  navigator.wakeLock.request("screen").then(w => { wake = w; w.addEventListener("release", () => { wake = null; }); }).catch(() => {});
}

/* ---------------- wiring & boot ---------------- */
function applyFont(){ document.documentElement.style.setProperty("--fs", (S().fontSize || 18) + "px"); }

function bind(){
  $("#startBtn").onclick = startLecture;
  $("#stopBtn").onclick = stopLecture;
  $("#flushBtn").onclick = () => {
    if(vad){ const rem = vad.flush(Date.now()); if(rem) processWavSegment(rem); }
    if(srRec && srRec._flushNow) srRec._flushNow();
  };
  $("#refreshMic").onclick = async () => {
    $("#refreshMic").disabled = true;
    await refreshMicDevices(true);
    $("#refreshMic").disabled = false;
    toast("已更新麥克風清單");
  };
  $("#emiEngine").value = S().emiEngine;
  $("#emiEngine").onchange = e => { S().emiEngine = e.target.value; saveEmi(); renderStatus(); setRecUi(); };
  $("#micDevice").onchange = e => { S().micDeviceId = e.target.value; saveEmi(); };

  $("#statusPill").onclick = () => { $("#settingsCard").open = true; $("#settingsCard").scrollIntoView({ behavior:"smooth", block:"start" }); };
  $("#fsUp").onclick = () => { S().fontSize = Math.min(34, (S().fontSize || 18) + 2); applyFont(); saveEmi(); };
  $("#fsDown").onclick = () => { S().fontSize = Math.max(14, (S().fontSize || 18) - 2); applyFont(); saveEmi(); };
  $("#showOrig").checked = S().showOrig !== false;
  $("#showOrig").onchange = e => { S().showOrig = e.target.checked; saveEmi(); renderStream(false); };
  $("#searchInput").oninput = () => renderStream(false);

  const list = $("#streamList");
  list.addEventListener("scroll", () => {
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    autoFollow = nearBottom;
    $("#jumpWrap").hidden = nearBottom;
  });
  $("#jumpLatest").onclick = () => {
    autoFollow = true;
    $("#jumpWrap").hidden = true;
    list.scrollTop = list.scrollHeight;
  };

  $("#exportMd").onclick = () => {
    if(!C().segments.length){ toast("目前還沒有字幕可以匯出。"); return; }
    downloadFile(safeBaseName() + ".md", AudioCore.formatLectureMd(C(), C().segments), "text/markdown;charset=utf-8");
  };
  $("#exportSrt").onclick = () => {
    if(!C().segments.length){ toast("目前還沒有字幕可以匯出。"); return; }
    downloadFile(safeBaseName() + ".srt", AudioCore.formatSrt(C().segments), "text/plain;charset=utf-8");
  };
  $("#exportVtt").onclick = () => {
    if(!C().segments.length){ toast("目前還沒有字幕可以匯出。"); return; }
    downloadFile(safeBaseName() + ".vtt", AudioCore.formatVtt(C().segments), "text/vtt;charset=utf-8");
  };

  let clearArmed = false, clearT;
  $("#clearSegs").onclick = () => {
    const b = $("#clearSegs");
    if(!clearArmed){ clearArmed = true; b.textContent = "確定清除？"; clearT = setTimeout(() => { clearArmed = false; b.textContent = "清除本堂字幕"; }, 3000); return; }
    clearTimeout(clearT); clearArmed = false; b.textContent = "清除本堂字幕";
    C().segments = []; retryWavMap.clear(); $("#timer").textContent = "00:00";
    saveEmi(); renderCourses(); renderStream(false);
  };

  $("#courseSelect").onchange = e => {
    if(recording) stopLecture();
    state.activeId = e.target.value;
    saveEmi(); bindCourseFields();
  };
  $("#addCourse").onclick = () => {
    if(recording) stopLecture();
    const nc = newCourse();
    state.courses.unshift(nc);
    state.activeId = nc.id;
    saveEmi(); renderCourses(); bindCourseFields();
    $("#prepCard").open = true;
    $("#courseTitle").focus();
  };
  const confirmDeleteCourse = () => {
    const c = C();
    if(!c) return;
    const name = c.title.trim() || "未命名課程";
    if(typeof window.confirm === "function" && !window.confirm("確定要刪除「" + name + "」與它的所有講義和字幕紀錄嗎？")) return;
    if(recording) stopLecture();
    state.courses = state.courses.filter(x => x.id !== c.id);
    if(!state.courses.length) state.courses.push(newCourse());
    state.activeId = state.courses[0].id;
    retryWavMap.clear();
    $("#timer").textContent = "00:00";
    saveEmi(); renderCourses(); bindCourseFields();
    toast("已刪除「" + name + "」");
  };
  $("#delCourse").onclick = confirmDeleteCourse;
  if($("#delCourseTop")) $("#delCourseTop").onclick = confirmDeleteCourse;

  $("#courseTitle").oninput = e => { C().title = e.target.value; renderCourses(); saveEmi(); };
  $("#instructor").oninput = e => { C().instructor = e.target.value; saveEmi(); };
  $("#courseDate").onchange = e => { C().date = e.target.value; saveEmi(); };
  $("#customTerms").oninput = e => { C().customTerms = e.target.value; renderDocs(); saveEmi(); };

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
    C().docs.push({ id:newId(), name:$("#pasteName").value.trim() || "貼上的講義", text:t, pages:null });
    $("#pasteText").value = ""; $("#pasteName").value = "";
    saveEmi(); renderDocs(); toast("已加入講義");
  };

  // Settings
  $("#audLang").value = S().audLang;
  $("#audLang").onchange = e => { S().audLang = e.target.value; saveEmi(); };
  $("#vadSens").value = String(S().vadSens);
  $("#vadSens").onchange = e => { S().vadSens = Number(e.target.value); saveEmi(); };
  $("#vadSilence").value = String(S().vadSilence);
  $("#vadSilence").onchange = e => { S().vadSilence = Number(e.target.value); saveEmi(); };
  $("#vadMaxSec").value = String(S().vadMaxSec);
  $("#vadMaxSec").onchange = e => { S().vadMaxSec = Number(e.target.value); saveEmi(); };

  const syncKeyUi = () => {
    const p = S().provider || "gemini";
    $("#provider").value = p;
    $("#apiKey").value = apiKeys[p] || "";
    $("#apiKey").placeholder = PLACEHOLDERS[p] || "";
    $("#textModel").placeholder = TEXT_MODELS[p] || "";
    renderStatus();
  };
  $("#provider").onchange = e => { S().provider = e.target.value; saveEmi(); syncKeyUi(); };
  $("#apiKey").oninput = e => { apiKeys[S().provider || "gemini"] = e.target.value.trim(); saveSharedKeys(); renderStatus(); };
  $("#rememberKey").checked = rememberKey;
  $("#rememberKey").onchange = e => { rememberKey = e.target.checked; saveSharedKeys(); };
  $("#geminiAudioModel").value = S().geminiAudioModel;
  $("#geminiAudioModel").oninput = e => { S().geminiAudioModel = e.target.value.trim() || "gemini-3.5-flash-lite"; saveEmi(); };
  $("#geminiLiveModel").value = S().geminiLiveModel;
  $("#geminiLiveModel").oninput = e => { S().geminiLiveModel = e.target.value.trim() || "gemini-4-live-translate"; saveEmi(); };
  $("#textModel").value = S().textModel || "";
  $("#textModel").oninput = e => { S().textModel = e.target.value.trim(); saveEmi(); };
  syncKeyUi();

  $("#testBtn").onclick = async () => {
    const r = $("#testResult"); r.className = "muted"; r.textContent = "測試中…";
    try{
      await callTextTranslate("Hello class, today we will discuss gradient descent.");
      r.className = "ok-text"; r.textContent = "連線正常，可以開始上課了。";
    }catch(e){
      r.textContent = "連線失敗：" + (e && e.message ? e.message : String(e));
    }
  };
}

loadEmi();
applyFont();
renderCourses();
bindCourseFields();
bind();
setRecUi();
refreshMicDevices(false);
})();
