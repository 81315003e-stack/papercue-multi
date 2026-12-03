# PaperCue · 研究者的會議小抄

研討會 Q&A 即時翻譯與擬答助手。事先匯入論文，現場用手機聽取觀眾提問，即時翻成中文，並擬出 30 秒內、附論文頁碼依據的回答。

這是原始碼包，歡迎修改成適合你自己的版本。

---

## 檔案結構

```
papercue-source/
├── index.html        頁面結構（各個卡片、按鈕、表單）
├── styles.css        外觀：配色、字體、版面
├── app.js            功能：匯入論文、翻譯、擬答、儲存、收音
├── build.mjs         把上面三個檔案組成單一檔案的小工具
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

然後用瀏覽器打開 http://localhost:8000 。到最下方「設定」貼上你自己的 Anthropic API 金鑰就能測試。

直接雙擊 index.html 也能打開，但部分瀏覽器在這種情況下會擋掉收音或檔案讀取，建議用上面的方式。

---

## 兩種執行方式（同一份程式碼）

| | 網站版 | claude.ai 版 |
|---|---|---|
| 放在哪 | Netlify、GitHub Pages、任何 HTTPS 網站 | 發布成 claude.ai 的 artifact |
| AI | 使用者自己的 Anthropic API 金鑰 | 使用者自己的 Claude 帳號，不需金鑰 |
| 資料 | 只存在該裝置的瀏覽器 | 存在使用者的 Claude 帳號，跨裝置同步 |
| 收音 | 頁面上的「開始聽」按鈕 | 手機鍵盤聽寫 |

程式會自動判斷現在在哪裡執行（`app.js` 裡的 `IN_VIEWER`）。只適用其中一種的說明文字，用 `only-claude`／`only-web` 這兩個 class 標記。

**發布成自己的 claude.ai 版**：先執行 `node build.mjs`，把 `dist/papercue.html` 交給 Claude，請它「把這個檔案發布成 artifact，並宣告 sample、db、user、downloads 這四個能力」。

**放上網站**：
- Netlify：到 app.netlify.com/drop，把整個資料夾拖進去。
- GitHub Pages：把檔案上傳到 repo，在 Settings › Pages 選 main 分支的根目錄。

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
| 網站版使用的模型 | `app.js` 的 `DEF.modelQuick`、`DEF.modelQuality`（使用者也能在「設定 › 進階」自行更改） |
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

- 網站版：論文、紀錄與 API 金鑰只存在使用者自己的瀏覽器；翻譯與擬答時，問題和論文內容直接從瀏覽器送到 Anthropic API。
- claude.ai 版：資料存在每位使用者自己的 Claude 帳號底下，其他人（包含發布者）都看不到。

AI 產生的回答是草稿，請核對論文與研究結果後再回答。
