/*
 * PaperCue Shared Audio Core — external mic capture, VU meter, VAD segmenter,
 * Gemini Live WebSocket client, glossary extraction, and subtitle exporters.
 *
 * Used by both:
 *   - index.html (Conference Real-Time Q&A mode)
 *   - emi.html   (EMI Lecture Bilingual Subtitle mode)
 *
 * Zero dependencies; pure browser JS + Node-testable utilities.
 */
(() => {
"use strict";

// ---- BEGIN audio-utils ----
function computeRms(float32){
  if(!float32 || !float32.length) return 0;
  let sum = 0;
  for(let i = 0; i < float32.length; i++){ const v = float32[i]; sum += v * v; }
  return Math.sqrt(sum / float32.length);
}

function downsampleTo16k(float32, inputRate){
  if(!float32 || !float32.length) return new Int16Array(0);
  const targetRate = 16000;
  if(!inputRate || inputRate === targetRate){
    const out = new Int16Array(float32.length);
    for(let i = 0; i < float32.length; i++){
      const s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    }
    return out;
  }
  const ratio = inputRate / targetRate;
  const outLen = Math.max(1, Math.floor(float32.length / ratio));
  const out = new Int16Array(outLen);
  for(let i = 0; i < outLen; i++){
    const start = Math.floor(i * ratio);
    const end = Math.min(float32.length, Math.floor((i + 1) * ratio));
    let sum = 0, count = 0;
    for(let j = start; j < end; j++){ sum += float32[j]; count++; }
    const avg = count ? sum / count : float32[Math.min(start, float32.length - 1)];
    const s = Math.max(-1, Math.min(1, avg));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

function concatInt16(chunks){
  let total = 0;
  for(const c of chunks) total += c.length;
  const out = new Int16Array(total);
  let off = 0;
  for(const c of chunks){ out.set(c, off); off += c.length; }
  return out;
}

function encodeWav16k(int16Samples){
  const samples = int16Samples instanceof Int16Array ? int16Samples : new Int16Array(0);
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const writeStr = (off, str) => { for(let i = 0; i < str.length; i++) v.setUint8(off + i, str.charCodeAt(i)); };
  writeStr(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  v.setUint32(16, 16, true);       // PCM fmt chunk size
  v.setUint16(20, 1, true);        // PCM format
  v.setUint16(22, 1, true);        // mono
  v.setUint32(24, 16000, true);    // sample rate
  v.setUint32(28, 32000, true);    // byte rate (16000 * 1 * 2)
  v.setUint16(32, 2, true);        // block align
  v.setUint16(34, 16, true);       // bits per sample
  writeStr(36, "data");
  v.setUint32(40, dataBytes, true);
  let pos = 44;
  for(let i = 0; i < samples.length; i++){ v.setInt16(pos, samples[i], true); pos += 2; }
  return new Uint8Array(buf);
}

function uint8ToBase64(bytes){
  if(!bytes || !bytes.length) return "";
  if(typeof Buffer !== "undefined" && typeof btoa === "undefined"){
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  const step = 0x8000;
  for(let i = 0; i < bytes.length; i += step){
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function int16ToBase64(int16){
  return uint8ToBase64(new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength));
}

class VadSegmenter {
  constructor(opts){
    const o = opts || {};
    this.rmsThreshold = o.rmsThreshold ?? 0.014;
    this.silenceMs = o.silenceMs ?? 1350;
    this.minSpeechMs = o.minSpeechMs ?? 700;
    this.maxSegmentMs = o.maxSegmentMs ?? 15000;
    this.preRollMs = o.preRollMs ?? 350;
    this.sessionStartMs = o.sessionStartMs ?? 0;
    this.reset(this.sessionStartMs);
  }
  reset(sessionStartMs){
    this.sessionStartMs = sessionStartMs ?? 0;
    this.preRoll = [];
    this.preRollSamples = 0;
    this.chunks = [];
    this.speechSamples = 0;
    this.inSpeech = false;
    this.speechStartMs = 0;
    this.lastVoiceMs = 0;
  }
  push(int16Chunk, rms, nowMs){
    if(!int16Chunk || !int16Chunk.length) return null;
    const isVoice = rms >= this.rmsThreshold;
    const chunkMs = (int16Chunk.length / 16000) * 1000;
    if(!this.inSpeech){
      if(isVoice){
        this.inSpeech = true;
        this.speechStartMs = Math.max(this.sessionStartMs, nowMs - (this.preRollSamples / 16000) * 1000);
        this.lastVoiceMs = nowMs;
        this.chunks = this.preRoll.slice();
        this.chunks.push(int16Chunk);
        this.speechSamples = this.preRollSamples + int16Chunk.length;
        this.preRoll = [];
        this.preRollSamples = 0;
      }else{
        this.preRoll.push(int16Chunk);
        this.preRollSamples += int16Chunk.length;
        const maxPreSamples = Math.floor((this.preRollMs / 1000) * 16000);
        while(this.preRoll.length > 1 && this.preRollSamples - this.preRoll[0].length >= maxPreSamples){
          this.preRollSamples -= this.preRoll[0].length;
          this.preRoll.shift();
        }
      }
      return null;
    }
    this.chunks.push(int16Chunk);
    this.speechSamples += int16Chunk.length;
    if(isVoice) this.lastVoiceMs = nowMs;
    const elapsedMs = (this.speechSamples / 16000) * 1000;
    const silentForMs = nowMs - this.lastVoiceMs;
    if(elapsedMs >= this.maxSegmentMs || (silentForMs >= this.silenceMs && elapsedMs >= this.minSpeechMs + chunkMs)){
      return this._emit(nowMs);
    }
    return null;
  }
  flush(nowMs){
    if(!this.inSpeech) return null;
    const elapsedMs = (this.speechSamples / 16000) * 1000;
    if(elapsedMs < this.minSpeechMs){
      this.inSpeech = false;
      this.chunks = [];
      this.speechSamples = 0;
      return null;
    }
    return this._emit(nowMs);
  }
  _emit(nowMs){
    const pcm = concatInt16(this.chunks);
    const durationMs = Math.round((pcm.length / 16000) * 1000);
    const startOffsetMs = Math.max(0, Math.round(this.speechStartMs - this.sessionStartMs));
    const endOffsetMs = Math.max(startOffsetMs + durationMs, Math.round(nowMs - this.sessionStartMs));
    this.inSpeech = false;
    this.chunks = [];
    this.speechSamples = 0;
    return { pcm, durationMs, startOffsetMs, endOffsetMs };
  }
}

function buildGeminiLiveSetup(opts){
  const o = opts || {};
  const rawModel = (o.model || "gemini-4-live-translate").trim();
  const model = rawModel.startsWith("models/") ? rawModel : "models/" + rawModel;
  const targetLang = o.targetLang || "zh-TW";
  const glossary = (o.glossary || "").trim();
  const isTranslateModel = /live-translate/i.test(rawModel);

  const setup = {
    model,
    inputAudioTranscription: {},
    outputAudioTranscription: {}
  };

  if(isTranslateModel){
    setup.generationConfig = {
      responseModalities: ["AUDIO"],
      translationConfig: {
        targetLanguageCode: targetLang,
        echoTargetLanguage: false
      }
    };
    if(glossary){
      setup.systemInstruction = {
        parts: [{ text: "Academic lecture / conference interpreting. Preserve or accurately translate these domain terms and names into Traditional Chinese (Taiwan usage):\n" + glossary }]
      };
    }
  }else{
    setup.generationConfig = {
      responseModalities: ["TEXT"]
    };
    const inst = "You are a real-time simultaneous interpreter. Listen to the spoken audio and immediately output ONLY the natural Traditional Chinese (Taiwan usage) translation. Do not answer the question or add commentary." +
      (glossary ? "\nDomain terms / context:\n" + glossary : "");
    setup.systemInstruction = { parts: [{ text: inst }] };
  }
  return { setup };
}

function parseGeminiLiveMessage(raw){
  let msg = raw;
  if(typeof raw === "string"){
    try{ msg = JSON.parse(raw); }catch(e){ return {}; }
  }
  if(!msg || typeof msg !== "object") return {};
  if(msg.error){
    const m = typeof msg.error === "string" ? msg.error : (msg.error.message || JSON.stringify(msg.error));
    return { error: m };
  }
  const out = {};
  if(msg.setupComplete) out.setupComplete = true;
  if(msg.goAway) out.goAway = msg.goAway;
  const sc = msg.serverContent;
  if(sc && typeof sc === "object"){
    if(sc.inputTranscription && typeof sc.inputTranscription.text === "string" && sc.inputTranscription.text){
      out.inputText = sc.inputTranscription.text;
    }
    if(sc.outputTranscription && typeof sc.outputTranscription.text === "string" && sc.outputTranscription.text){
      out.outputText = sc.outputTranscription.text;
    }
    if(sc.modelTurn && Array.isArray(sc.modelTurn.parts)){
      let txt = "";
      for(const p of sc.modelTurn.parts){
        if(p && p.thought !== true && typeof p.text === "string") txt += p.text;
      }
      if(txt) out.modelText = txt;
    }
    if(sc.turnComplete) out.turnComplete = true;
    if(sc.interrupted) out.interrupted = true;
  }
  return out;
}

function pad2(n){ return String(Math.floor(n)).padStart(2, "0"); }
function pad3(n){ return String(Math.floor(n)).padStart(3, "0"); }

function formatSrtTime(ms){
  const t = Math.max(0, Math.round(ms || 0));
  const h = Math.floor(t / 3600000);
  const m = Math.floor((t % 3600000) / 60000);
  const s = Math.floor((t % 60000) / 1000);
  const r = t % 1000;
  return pad2(h) + ":" + pad2(m) + ":" + pad2(s) + "," + pad3(r);
}

function formatVttTime(ms){
  return formatSrtTime(ms).replace(",", ".");
}

function formatClock(ms){
  const t = Math.max(0, Math.round(ms || 0));
  const h = Math.floor(t / 3600000);
  const m = Math.floor((t % 3600000) / 60000);
  const s = Math.floor((t % 60000) / 1000);
  return h > 0 ? (pad2(h) + ":" + pad2(m) + ":" + pad2(s)) : (pad2(m) + ":" + pad2(s));
}

function formatSrt(segments){
  const list = (segments || []).filter(s => s && (s.orig || s.zh));
  return list.map((s, idx) => {
    const start = formatSrtTime(s.startMs);
    const end = formatSrtTime(Math.max((s.startMs || 0) + 1000, s.endMs || ((s.startMs || 0) + 4000)));
    const lines = [];
    if(s.zh) lines.push(s.zh.trim());
    if(s.orig) lines.push(s.orig.trim());
    return (idx + 1) + "\n" + start + " --> " + end + "\n" + lines.join("\n");
  }).join("\n\n") + (list.length ? "\n" : "");
}

function formatVtt(segments){
  const list = (segments || []).filter(s => s && (s.orig || s.zh));
  const body = list.map(s => {
    const start = formatVttTime(s.startMs);
    const end = formatVttTime(Math.max((s.startMs || 0) + 1000, s.endMs || ((s.startMs || 0) + 4000)));
    const lines = [];
    if(s.zh) lines.push(s.zh.trim());
    if(s.orig) lines.push(s.orig.trim());
    return start + " --> " + end + "\n" + lines.join("\n");
  }).join("\n\n");
  return "WEBVTT\n\n" + body + (body ? "\n" : "");
}

function formatLectureMd(course, segments){
  const c = course || {};
  const list = (segments || []).filter(s => s && (s.orig || s.zh));
  const lines = [
    "# " + (c.title || "EMI 課程雙語逐字稿"),
    ""
  ];
  const meta = [];
  if(c.instructor) meta.push("授課教師：" + c.instructor);
  if(c.date) meta.push("日期：" + c.date);
  if(c.docs && c.docs.length) meta.push("參考講義：" + c.docs.map(d => d.name).join("、"));
  if(meta.length) lines.push(meta.join(" · "), "");
  lines.push("---", "");
  for(const s of list){
    lines.push("### [" + formatClock(s.startMs) + "]");
    if(s.zh) lines.push(s.zh.trim(), "");
    if(s.orig) lines.push("> " + s.orig.trim(), "");
  }
  return lines.join("\n");
}

function extractGlossaryTerms(docs, maxTerms){
  const limit = maxTerms || 60;
  const text = (docs || []).map(d => d && d.text ? d.text : "").join("\n");
  if(!text.trim()) return [];
  const counts = new Map();
  const add = term => {
    const t = term.trim();
    if(t.length < 2 || t.length > 48) return;
    counts.set(t, (counts.get(t) || 0) + 1);
  };
  // Acronyms like CNN, LoRA, ANOVA, p-value, RNA-seq
  const acro = text.match(/\b[A-Z][A-Za-z0-9-]{1,12}\b/g) || [];
  const stop = new Set(["The","This","That","These","Those","With","From","Into","When","Where","What","Which","While","There","Their","They","Your","About","After","Before","Table","Figure","Page","Section","Chapter","Slide","Note","Example","Summary","Introduction","Conclusion","References","Appendix"]);
  for(const w of acro){
    if(!stop.has(w) && (/[A-Z]{2,}/.test(w) || /[a-z][A-Z]/.test(w) || /-/.test(w))) add(w);
  }
  // Multi-word capitalized technical phrases (e.g. Gradient Descent, Cross Validation)
  const phrases = text.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3}\b/g) || [];
  for(const p of phrases){
    const first = p.split(/\s+/)[0];
    if(!stop.has(first)) add(p);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit)
    .map(e => e[0]);
}
// ---- END audio-utils ----

/* ---------------- browser microphone capture ---------------- */
async function listAudioInputs(requestPermission){
  if(!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
  if(requestPermission && navigator.mediaDevices.getUserMedia){
    try{
      const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
      tmp.getTracks().forEach(t => t.stop());
    }catch(e){}
  }
  const devs = await navigator.mediaDevices.enumerateDevices();
  return devs.filter(d => d.kind === "audioinput").map((d, i) => ({
    deviceId: d.deviceId,
    label: d.label || ("麥克風 " + (i + 1))
  }));
}

class MicCapture {
  constructor(opts){
    this.opts = opts || {};
    this.stream = null;
    this.ctx = null;
    this.source = null;
    this.processor = null;
    this.gain = null;
    this.running = false;
    this.pending = [];
    this.pendingLen = 0;
    this.packetSamples = Math.round(((this.opts.packetMs || 100) / 1000) * 16000);
  }
  async start(){
    const isDisplay = this.opts.deviceId === "__display__";
    if(isDisplay){
      if(!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia){
        throw new Error("此瀏覽器不支援分頁／系統聲音擷取，請使用電腦版 Chrome 或 Edge。");
      }
      this.stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        },
        systemAudio: "include",
        preferCurrentTab: false
      });
      const audioTracks = this.stream.getAudioTracks();
      if(!audioTracks.length){
        this.stream.getTracks().forEach(t => t.stop());
        this.stream = null;
        throw new Error("未偵測到音訊！請在跳出的視窗選擇 Google Meet／Zoom 分頁（或整個螢幕），並務必勾選「分享分頁音訊 / 分享系統音訊」。");
      }
      audioTracks[0].addEventListener("ended", () => {
        if(this.running && this.opts.onEnded) this.opts.onEnded();
      });
    }else{
      if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
        throw new Error("此瀏覽器不支援外接麥克風收音（需要 HTTPS 或 localhost）。");
      }
      const audioConstraint = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      };
      if(this.opts.deviceId && this.opts.deviceId !== "default"){
        audioConstraint.deviceId = { ideal: this.opts.deviceId };
      }
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx();
    if(this.ctx.state === "suspended") await this.ctx.resume();
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
    this.gain = this.ctx.createGain();
    this.gain.gain.value = 0;
    this.running = true;

    this.processor.onaudioprocess = ev => {
      if(!this.running) return;
      const input = ev.inputBuffer.getChannelData(0);
      const rms = computeRms(input);
      if(this.opts.onLevel) this.opts.onLevel(rms);
      const pcm = downsampleTo16k(input, this.ctx.sampleRate);
      if(!pcm.length) return;
      this.pending.push(pcm);
      this.pendingLen += pcm.length;
      if(this.pendingLen >= this.packetSamples){
        const merged = concatInt16(this.pending);
        this.pending = [];
        this.pendingLen = 0;
        if(this.opts.onPcm) this.opts.onPcm(merged, rms, Date.now());
      }
    };

    this.source.connect(this.processor);
    this.processor.connect(this.gain);
    this.gain.connect(this.ctx.destination);
    const track = this.stream.getAudioTracks()[0];
    return isDisplay ? ("分頁／系統聲音" + (track && track.label ? ("：" + track.label) : "")) : (track ? track.label : "");
  }
  stop(){
    this.running = false;
    if(this.pendingLen && this.opts.onPcm){
      const merged = concatInt16(this.pending);
      this.pending = [];
      this.pendingLen = 0;
      this.opts.onPcm(merged, 0, Date.now());
    }
    try{ this.processor && this.processor.disconnect(); }catch(e){}
    try{ this.source && this.source.disconnect(); }catch(e){}
    try{ this.gain && this.gain.disconnect(); }catch(e){}
    try{ this.stream && this.stream.getTracks().forEach(t => t.stop()); }catch(e){}
    try{ this.ctx && this.ctx.close(); }catch(e){}
    this.processor = this.source = this.gain = this.stream = this.ctx = null;
  }
}

/* ---------------- Gemini Live WebSocket session ---------------- */
class GeminiLiveSession {
  constructor(opts){
    this.opts = opts || {};
    this.ws = null;
    this.ready = false;
    this.closedByUser = false;
  }
  connect(){
    return new Promise((resolve, reject) => {
      const key = (this.opts.apiKey || "").trim();
      if(!key){ reject(new Error("缺少 Gemini API 金鑰")); return; }
      const url = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.BidiGenerateContent?key=" + encodeURIComponent(key);
      let settled = false;
      const ws = new WebSocket(url);
      this.ws = ws;
      this.ready = false;
      this.closedByUser = false;

      const timer = setTimeout(() => {
        if(!settled){
          settled = true;
          try{ ws.close(); }catch(e){}
          reject(new Error("Gemini Live 連線逾時，請確認網路或模型名稱。"));
        }
      }, 12000);

      ws.onopen = () => {
        const payload = buildGeminiLiveSetup({
          model: this.opts.model || "gemini-4-live-translate",
          targetLang: this.opts.targetLang || "zh-TW",
          glossary: this.opts.glossary || ""
        });
        ws.send(JSON.stringify(payload));
      };

      ws.onmessage = async ev => {
        let text = "";
        if(typeof ev.data === "string") text = ev.data;
        else if(ev.data instanceof Blob) text = await ev.data.text();
        else if(ev.data instanceof ArrayBuffer) text = new TextDecoder().decode(ev.data);
        const parsed = parseGeminiLiveMessage(text);
        if(parsed.error){
          if(!settled){ settled = true; clearTimeout(timer); reject(new Error(parsed.error)); }
          else if(this.opts.onError) this.opts.onError(parsed.error);
          return;
        }
        if(parsed.setupComplete && !this.ready){
          this.ready = true;
          if(!settled){ settled = true; clearTimeout(timer); resolve(); }
          if(this.opts.onReady) this.opts.onReady();
        }
        if(parsed.inputText && this.opts.onInput) this.opts.onInput(parsed.inputText);
        if(parsed.outputText && this.opts.onOutput) this.opts.onOutput(parsed.outputText);
        if(parsed.modelText && this.opts.onOutput) this.opts.onOutput(parsed.modelText);
        if(parsed.turnComplete && this.opts.onTurnComplete) this.opts.onTurnComplete();
        if(parsed.goAway && this.opts.onGoAway) this.opts.onGoAway(parsed.goAway);
      };

      ws.onerror = () => {
        if(!settled){
          settled = true; clearTimeout(timer);
          reject(new Error("Gemini Live WebSocket 連線失敗，請確認金鑰與模型名稱。"));
        }else if(this.opts.onError){
          this.opts.onError("即時串流連線中斷");
        }
      };

      ws.onclose = ev => {
        this.ready = false;
        if(!settled){
          settled = true; clearTimeout(timer);
          const reason = ev.reason ? ("（" + ev.reason + "）") : ("（code " + ev.code + "）");
          reject(new Error("Gemini Live 連線被關閉" + reason));
        }else if(!this.closedByUser && this.opts.onClose){
          this.opts.onClose(ev);
        }
      };
    });
  }
  sendPcm16k(int16){
    if(!this.ws || !this.ready || this.ws.readyState !== 1) return;
    const data = int16ToBase64(int16);
    this.ws.send(JSON.stringify({
      realtimeInput: {
        audio: { mimeType: "audio/pcm;rate=16000", data }
      }
    }));
  }
  sendAudioStreamEnd(){
    if(!this.ws || !this.ready || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
  }
  close(){
    this.closedByUser = true;
    this.ready = false;
    if(this.ws){
      try{ this.ws.close(1000, "user_stop"); }catch(e){}
      this.ws = null;
    }
  }
}

window.PaperCueAudio = {
  computeRms,
  downsampleTo16k,
  concatInt16,
  encodeWav16k,
  uint8ToBase64,
  int16ToBase64,
  VadSegmenter,
  buildGeminiLiveSetup,
  parseGeminiLiveMessage,
  formatSrtTime,
  formatVttTime,
  formatClock,
  formatSrt,
  formatVtt,
  formatLectureMd,
  extractGlossaryTerms,
  listAudioInputs,
  MicCapture,
  GeminiLiveSession
};
})();
