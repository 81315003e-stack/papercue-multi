# PaperCue · 研究者的會議小抄

> 本版本改自原作者：同學（請填姓名或 GitHub 帳號）的 PaperCue，新增 OpenRouter 支援。

研討會 Q&A 即時翻譯與擬答助手。事先匯入論文，現場用手機聽取觀眾提問，即時翻成中文，並擬出 30 秒內、附論文頁碼依據的回答。

這是原始碼包，歡迎修改成適合你自己的版本。

---

## 檔案結構

```
papercue-openrouter/
├── index.html        頁面結構（各個卡片、按鈕、表單）
├── styles.css        外觀：配色、字體、版面
├── app.js            功能：匯入論文、翻譯、擬答、儲存、收音
├── build.mjs         把上面三個檔案組成單一檔案的小工具
├── test/
│   └── sse.test.mjs  SSE 串流解析與錯誤碼對應測試（Node 18+）
├── dist/
│   └── papercue.html 已組好的單一檔案版本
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

然後用瀏覽器打開 http://localhost:8000 。到最下方「設定」選擇 AI 供應商（預設為 **OpenRouter**，也可改選 **Anthropic**）並貼上對應的 API 金鑰就能測試。

直接雙擊 index.html 也能打開，但部分瀏覽器在這種情況下會擋掉收音或檔案讀取，建議用上面的方式。

---

## OpenRouter 快速開始

沒有 Claude／Anthropic 帳號也能使用網站版，只需設定 OpenRouter：

1. 到 [openrouter.ai](https://openrouter.ai/) 註冊帳號。
2. 到 Credits 儲值少量額度（依實際用量計費）。
3. 到 [openrouter.ai/keys](https://openrouter.ai/keys) 建立一把 API 金鑰（開頭為 `sk-or-...`）。
4. 打開 PaperCue 最下方的「設定」，供應商維持 **OpenRouter**，貼上金鑰。
5. 按「測試連線」，看到「連線正常，可以上台了。」就完成了。
6. 如需改用其他模型（例如 GPT、Gemini 或不同版本的 Claude），展開「進階：指定模型」，到 [openrouter.ai/models](https://openrouter.ai/models) 複製模型名稱（model ID）貼上即可。

> **隱私提醒**：未發表論文請避免使用名稱帶 `:free` 的免費模型，部分供應商會保留或拿資料訓練；可在 OpenRouter 的 **Settings › Privacy** 關閉資料保留與訓練選項。

---

## 兩種執行方式（同一份程式碼）

| | 網站版 | claude.ai 版 |
|---|---|---|
| 放在哪 | Netlify、GitHub Pages、任何 HTTPS 網站 | 發布成 claude.ai 的 artifact |
| AI | 使用者自己的 OpenRouter（預設）或 Anthropic API 金鑰 | 使用者自己的 Claude 帳號，不需金鑰 |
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
| SSE 串流解析與 HTTP 錯誤碼對應 | `app.js` 的 `parseSseLine()`、`httpErrorCode()`、`readSse()`（位於 `BEGIN sse-parse` / `END sse-parse` 標記之間）與 `apiStream()` |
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

- 網站版：論文、紀錄與 API 金鑰只存在使用者自己的瀏覽器；翻譯與擬答時，問題和論文內容直接從瀏覽器送到你選擇的供應商（OpenRouter 或 Anthropic API）。使用 OpenRouter 時，未發表論文請避開名稱帶 `:free` 的免費模型，並可在 OpenRouter 的 Settings › Privacy 關閉資料保留／訓練。
- claude.ai 版：資料存在每位使用者自己的 Claude 帳號底下，其他人（包含發布者）都看不到。

AI 產生的回答是草稿，請核對論文與研究結果後再回答。
