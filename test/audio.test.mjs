import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../audio-core.js", import.meta.url), "utf8");
const m = src.match(/\/\/ ---- BEGIN audio-utils ----\r?\n([\s\S]*?)\/\/ ---- END audio-utils ----/);
assert.ok(m, "audio-utils marker block not found in audio-core.js");

const {
  computeRms,
  downsampleTo16k,
  encodeWav16k,
  uint8ToBase64,
  VadSegmenter,
  buildGeminiLiveSetup,
  parseGeminiLiveMessage,
  formatSrtTime,
  formatVttTime,
  formatSrt,
  formatVtt,
  formatLectureMd,
  extractGlossaryTerms
} = new Function(
  m[1] +
    "\nreturn { computeRms, downsampleTo16k, encodeWav16k, uint8ToBase64, VadSegmenter, buildGeminiLiveSetup, parseGeminiLiveMessage, formatSrtTime, formatVttTime, formatSrt, formatVtt, formatLectureMd, extractGlossaryTerms };"
)();

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log("PASS:", name);
}

await test("computeRms computes silence and signal levels", () => {
  assert.equal(computeRms(new Float32Array([0, 0, 0, 0])), 0);
  assert.ok(Math.abs(computeRms(new Float32Array([0.5, -0.5, 0.5, -0.5])) - 0.5) < 1e-6);
});

await test("downsampleTo16k converts 48kHz to 16kHz Int16 PCM", () => {
  const f48 = new Float32Array(4800).fill(0.5);
  const pcm = downsampleTo16k(f48, 48000);
  assert.equal(pcm.length, 1600);
  assert.ok(pcm[0] > 16000 && pcm[0] < 17000);
});

await test("encodeWav16k produces valid 44-byte RIFF/WAVE header", () => {
  const pcm = new Int16Array([0, 1000, -1000, 32767]);
  const wav = encodeWav16k(pcm);
  assert.equal(wav.length, 44 + 8);
  const riff = String.fromCharCode(wav[0], wav[1], wav[2], wav[3]);
  const wave = String.fromCharCode(wav[8], wav[9], wav[10], wav[11]);
  const view = new DataView(wav.buffer);
  assert.equal(riff, "RIFF");
  assert.equal(wave, "WAVE");
  assert.equal(view.getUint16(22, true), 1);     // mono
  assert.equal(view.getUint32(24, true), 16000); // 16 kHz
  assert.equal(view.getUint16(34, true), 16);    // 16-bit
  assert.equal(view.getUint32(40, true), 8);     // data bytes
  assert.ok(uint8ToBase64(wav).startsWith("UklGR"));
});

await test("VadSegmenter emits after speech + silence with pre-roll", () => {
  const vad = new VadSegmenter({
    rmsThreshold: 0.02,
    silenceMs: 400,
    minSpeechMs: 300,
    maxSegmentMs: 5000,
    preRollMs: 200,
    sessionStartMs: 1000
  });
  const chunk = new Int16Array(1600); // 100ms at 16kHz
  // 200ms pre-roll silence
  assert.equal(vad.push(chunk, 0.002, 1100), null);
  assert.equal(vad.push(chunk, 0.002, 1200), null);
  // 400ms voice
  assert.equal(vad.push(chunk, 0.05, 1300), null);
  assert.equal(vad.push(chunk, 0.05, 1400), null);
  assert.equal(vad.push(chunk, 0.05, 1500), null);
  assert.equal(vad.push(chunk, 0.05, 1600), null);
  // 400ms trailing silence triggers emission
  assert.equal(vad.push(chunk, 0.001, 1700), null);
  assert.equal(vad.push(chunk, 0.001, 1800), null);
  assert.equal(vad.push(chunk, 0.001, 1900), null);
  const seg = vad.push(chunk, 0.001, 2000);
  assert.ok(seg, "expected segment emission");
  assert.ok(seg.durationMs >= 800, "should include pre-roll + speech + trailing silence");
  assert.ok(seg.startOffsetMs <= 200, "startOffsetMs should include pre-roll");
});

await test("VadSegmenter enforces maxSegmentMs for continuous speech", () => {
  const vad = new VadSegmenter({ rmsThreshold: 0.01, maxSegmentMs: 500, sessionStartMs: 0 });
  const chunk = new Int16Array(1600); // 100ms
  let emitted = null;
  for (let i = 1; i <= 6; i++) {
    const r = vad.push(chunk, 0.1, i * 100);
    if (r) { emitted = r; break; }
  }
  assert.ok(emitted);
  assert.equal(emitted.durationMs, 500);
});

await test("buildGeminiLiveSetup configures gemini-4-live-translate with translationConfig", () => {
  const msg = buildGeminiLiveSetup({ model: "gemini-4-live-translate", targetLang: "zh-TW", glossary: "LoRA, ANOVA" });
  assert.equal(msg.setup.model, "models/gemini-4-live-translate");
  assert.deepEqual(msg.setup.generationConfig.responseModalities, ["AUDIO"]);
  assert.equal(msg.setup.generationConfig.translationConfig.targetLanguageCode, "zh-TW");
  assert.deepEqual(msg.setup.inputAudioTranscription, {});
  assert.deepEqual(msg.setup.outputAudioTranscription, {});
  assert.ok(msg.setup.systemInstruction.parts[0].text.includes("LoRA, ANOVA"));
});

await test("parseGeminiLiveMessage extracts transcripts, setupComplete, and goAway", () => {
  assert.deepEqual(parseGeminiLiveMessage('{"setupComplete":{}}'), { setupComplete: true });
  const p = parseGeminiLiveMessage(JSON.stringify({
    serverContent: {
      inputTranscription: { text: "Hello class" },
      outputTranscription: { text: "大家好" },
      turnComplete: true
    }
  }));
  assert.equal(p.inputText, "Hello class");
  assert.equal(p.outputText, "大家好");
  assert.equal(p.turnComplete, true);
  assert.deepEqual(parseGeminiLiveMessage('{"goAway":{"timeLeft":"50s"}}'), { goAway: { timeLeft: "50s" } });
});

await test("formatSrt, formatVtt, and formatLectureMd format bilingual subtitles properly", () => {
  assert.equal(formatSrtTime(3661505), "01:01:01,505");
  assert.equal(formatVttTime(3661505), "01:01:01.505");
  const segs = [
    { startMs: 0, endMs: 4200, orig: "Today we cover ANOVA.", zh: "今天我們講變異數分析。" },
    { startMs: 5000, endMs: 9500, orig: "Check the p-value.", zh: "請看 p 值。" }
  ];
  const srt = formatSrt(segs);
  assert.ok(srt.includes("1\n00:00:00,000 --> 00:00:04,200\n今天我們講變異數分析。\nToday we cover ANOVA."));
  const vtt = formatVtt(segs);
  assert.ok(vtt.startsWith("WEBVTT\n\n00:00:00.000 --> 00:00:04.200"));
  const md = formatLectureMd({ title: "Statistics 101", instructor: "Prof. Lin", date: "2026-12-23" }, segs);
  assert.ok(md.includes("# Statistics 101"));
  assert.ok(md.includes("### [00:00]"));
  assert.ok(md.includes("> Today we cover ANOVA."));
});

await test("extractGlossaryTerms picks domain acronyms and technical phrases", () => {
  const docs = [{ text: "We evaluate LoRA and ANOVA with Gradient Descent. LoRA outperforms baseline. Gradient Descent converges." }];
  const terms = extractGlossaryTerms(docs, 10);
  assert.ok(terms.includes("LoRA"));
  assert.ok(terms.includes("ANOVA"));
  assert.ok(terms.includes("Gradient Descent"));
});

console.log(`\nAll ${passed} audio/EMI tests passed.`);
