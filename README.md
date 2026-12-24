# PaperCue · 研究者的會議小抄

> 本版本改自原作者：zihyan97 的 PaperCue，新增 OpenRouter、OpenAI 與 Google Gemini 直連支援（連同原本的 Anthropic 共四家供應商）。

研討會 Q&A 即時翻譯與擬答助手，並內建獨立的 **EMI 聽課雙語字幕版**，兩個版本共用同一組瀏覽器 API 金鑰：

- **🎙️ 研討會即時版（`index.html`）**：事先匯入論文，現場透過外接麥克風＋ **Gemini Live 超低延遲串流（1–2 秒雙語）** 或瀏覽器語音辨識收聽提問，即時翻成中文並擬出 30 秒內、附論文頁碼依據的回答。
- **🎓 EMI 聽課版（`emi.html`）**：專為 1–3 小時英文授課設計，支援**外接麥克風選擇＋即時音量條**、**VAD 智慧分段送 Gemini 音訊直翻（安靜不耗額度）**、匯入投影片／講義 PDF 自動抽取專有名詞校正翻譯、關鍵字即時搜尋，以及課後一鍵匯出 **Markdown / SRT / WebVTT**。

這是原始碼包，歡迎修改成適合你自己的版本。

---

## 檔案結構

```
papercue-multi/
├── index.html          研討會即時版（論文 Q&A ＋ Gemini Live 即時串流）
├── emi.html            EMI 聽課版（外接麥克風 ＋ VAD 分段雙語字幕 ＋ 匯出）
├── styles.css          共用外觀：配色、字體、版面、音量條與字幕流
├── audio-core.js       共用音訊核心：外接麥克風、16kHz PCM/WAV、VAD、Gemini Live、SRT/VTT 匯出
├── app.js              研討會版邏輯：匯入論文、即時翻譯、擬答、儲存
├── emi.js              EMI 聽課版邏輯：講義專有名詞、分段聽譯、搜尋與匯出
├── build.mjs           打包成單一檔案（dist/papercue.html 與 dist/papercue-emi.html）
├── test/
│   ├── sse.test.mjs    請求組裝、SSE 串流解析與錯誤碼對應測試（Node 18+）
│   └── audio.test.mjs  音訊重取樣、WAV、VAD、Gemini Live 與 SRT/VTT 測試（Node 18+）
├── dist/
│   ├── papercue.html     已組好的研討會單檔版本
│   └── papercue-emi.html 已組好的 EMI 聽課單檔版本
└── README.md
```

沒有任何需要安裝的套件。PDF 與 Word 的讀取用 cdnjs 上的 pdf.js 3.11.174 和 mammoth 1.6.0，執行時自動載入。

---

## 在自己電腦上執行

在這個資料夾裡開終端機，擇一執行：

```bash
python3 -m http.server 8000
# 或
npx serve .
```

然後用瀏覽器打開 http://localhost:8000 。到最下方「設定」選擇 AI 供應商（支援 **OpenRouter（預設）**、**OpenAI**、**Google Gemini**、**Anthropic**）並貼上對應的 API 金鑰就能測試。

直接雙擊 index.html 也能打開，但部分瀏覽器在這種情況下會擋掉收音或檔案讀取，建議用上面的方式。

---

## 快速開始

網站版支援四家 AI 供應商直連，擇一取得 API 金鑰即可使用：

| 供應商 | 去哪裡拿金鑰 | 要不要先儲值 | 適合誰 |
|---|---|---|---|
| **OpenRouter**（預設） | [openrouter.ai/keys](https://openrouter.ai/keys)（`sk-or-...`） | 要（先儲值，依用量計費） | 一把金鑰用全部模型（Claude、GPT、Gemini 等） |
| **OpenAI** | [platform.openai.com/api-keys](https://platform.openai.com/api-keys)（`sk-...`） | 要（需先儲值 API 額度） | 已經有該平台帳號 |
| **Google Gemini** | [aistudio.google.com/apikey](https://aistudio.google.com/apikey)（`AIza...`） | 不用（有免費額度；未發表論文建議到 Google Cloud 開啟付費方案） | 已經有該平台帳號 |
| **Anthropic** | [console.anthropic.com](https://console.anthropic.com)（`sk-ant-...`） | 要（依 API 用量計費） | 原本就用 Claude API |

> **注意**：月費訂閱（**ChatGPT Plus**、**Gemini Advanced**、**Claude Pro**）**不是** API 金鑰，兩者分開計費，無法直接填進這裡使用。

設定步驟：
1. 打開 PaperCue 最下方的「設定」，選擇你使用的 **AI 供應商**，貼上對應的 API 金鑰。
2. 按「測試連線」，看到「連線正常，可以上台了。」就完成了。
3. 如需更換模型，展開「進階：指定模型」，點選該供應商附帶的模型查詢連結複製模型名稱（model ID）貼上即可。

---

## 兩種執行方式（同一份程式碼）

| | 網站版 | claude.ai 版 |
|---|---|---|
| 放在哪 | Netlify、GitHub Pages、任何 HTTPS 網站 | 發布成 claude.ai 的 artifact |
| AI | 使用者自己的 API 金鑰（OpenRouter、OpenAI、Google Gemini 或 Anthropic） | 使用者自己的 Claude 帳號，不需金鑰 |
| 資料 | 只存在該裝置的瀏覽器 | 存在使用者的 Claude 帳號，跨裝置同步 |
| 收音 | 頁面上的「開始聽」按鈕 | 手機鍵盤聽寫 |

程式會自動判斷現在在哪裡執行（`app.js` 裡的 `IN_VIEWER`）。只適用其中一種的說明文字，用 `only-claude`／`only-web` 這兩個 class 標記。

**發布成自己的 claude.ai 版**：先執行 `node build.mjs`，把 `dist/papercue.html` 交給 Claude，請它「把這個檔案發布成 artifact，並宣告 sample、db、user、downloads 這四個能力」。

### 部署到 GitHub Pages

1. 將這個 repo 推上 GitHub。
2. 到 GitHub repo 的 **Settings › Pages**。
3. 在 **Build and deployment** 選擇 **Deploy from a branch**，分支選 **main**、資料夾選 **/ (root)**，按 Save。
4. 等一兩分鐘後，打開 GitHub Pages 提供的 `https://<帳號>.github.io/<repo>/` 即可使用。

> **說明**：部署到 GitHub Pages（或 Netlify）**不需要先 build**，因為根目錄的 `index.html` 會直接載入同資料夾的 `styles.css` 與 `app.js`。`node build.mjs` 產生的 `dist/papercue.html` 只是方便單檔分享或發布成 claude.ai artifact 的版本。

**其他託管方式**：
- Netlify：到 app.netlify.com/drop，把整個資料夾拖進去。

---

## 修改指南：想改什麼，去哪裡改

| 想改的東西 | 位置 |
|---|---|
| 配色、字體 | `styles.css` 最上面 `:root` 的色彩與字體變數；深色模式在下方兩段 `prefers-color-scheme: dark` 與 `[data-theme="dark"]` |
| 回答長度（30 秒、60 秒…） | `app.js` 的 `LENGTH` |
| 回答的禮貌開頭與結尾 | `app.js` 的 `POLITE` |
| 擬答的整體指示 | `app.js` 的 `answerPrompt()` |
| 翻譯的指示 | `app.js` 的 `translatePrompt()` |
| 預測提問（演練）的指示 | `app.js` 的 `predict()` |
| 觀眾語言選項 | `index.html` 的 `#audLang` 選單，加上 `app.js` 的 `LANG_NAME`、`LANG_ZH` |
| 回答語言選項 | `index.html` 的 `#replyLang` 選單，加上 `app.js` 的 `REPLY` |
| 預設設定（語言、長度、字級…） | `app.js` 的 `DEF` |
| 供應商與各供應商預設模型 | `app.js` 的 `MODELS`、`DEF.provider`、`DEF.modelQuick`、`DEF.modelQuality`（使用者也能在「設定 › 進階」自行更改） |
| 請求組裝、SSE 串流解析與 HTTP 錯誤碼對應 | `app.js` 的 `buildRequest()`、`parseSseLine()`、`httpErrorCode()`、`readSse()`（位於 `BEGIN sse-parse` / `END sse-parse` 標記之間）與 `apiStream()` |
| 跑 SSE 單元測試 | 終端機執行 `node test/sse.test.mjs`（需 Node 18+，免安裝套件） |
| 自動略過參考文獻的規則 | `app.js` 的 `stripRefs()` |
| 長論文挑選段落的方式 | `app.js` 的 `buildContext()` |
| 示範用的範例問答 | `app.js` 的 `EXAMPLE` |
| 匯出紀錄的格式 | `app.js` 的 `exportMd()` |
| 介面文字 | 大多在 `index.html`；狀態與錯誤訊息在 `app.js` 的 `errMsg()`、`NO_ENGINE_MSG`、`setSync()` |

**請注意**
- `app.js` 的 `LS = "podium.v1"` 是瀏覽器裡的儲存名稱。改掉它，使用者之前存的論文和紀錄就讀不到了。
- 不要把任何 API 金鑰寫進程式碼。網站上的檔案任何人都看得到。

---

## 資料與隱私

- 網站版：論文、紀錄與 API 金鑰只存在使用者自己的瀏覽器；翻譯與擬答時，問題和論文內容直接從瀏覽器送到你選擇的供應商（OpenRouter、OpenAI、Google Gemini 或 Anthropic API）。
  - 使用 **OpenRouter** 時，未發表論文請避開名稱帶 `:free` 的免費模型（部分供應商會保留或拿資料訓練），並可在 OpenRouter 的 **Settings › Privacy** 關閉資料保留／訓練。
  - 使用 **Google Gemini** 時，免費額度的內容可能被 Google 用來改進產品；若涉及未發表論文，建議到 Google Cloud 開啟付費方案。
- claude.ai 版：資料存在每位使用者自己的 Claude 帳號底下，其他人（包含發布者）都看不到。

AI 產生的回答是草稿，請核對論文與研究結果後再回答。
