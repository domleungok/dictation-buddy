# 默書小幫手 · Dictation Buddy PWA

暖紙文具風格的離線默書 Progressive Web App，支援 **繁體中文／English 雙語介面**（獨立於粵語／英文／普通話默書朗讀語言）、**Firebase 家長帳戶登入與雲端即時同步（Web ↔ 已安裝 PWA）**、雙模式默書、錯字重默庫、本地離線 QR 掃碼分享及影相高對比繁英雙語 OCR。

## 核心功能 / Key Features

- **繁體中文／English 雙語介面切換**：頂部一鍵切換 `EN / 中文` 介面語言，完全獨立於默書朗讀語言，英語介面家長或學生亦可流暢進行粵語／普通話中文默書。
- **家長登入與跨裝置／PWA 即時雲端同步（Firebase Auth + Cloud Firestore）**：
  - 支援 **Google 帳戶登入** 及 **電郵密碼註冊／登入**，每位家長擁有獨立私密題庫與錯字庫（`users/{uid}/lists`）。
  - 網頁版與已安裝的 iOS / Android PWA 即時雙向同步，離線時自動讀取本機快取並在恢復網絡後自動同步。
  - 亦支援免登入本機模式：內置同瀏覽器即時同步（`storage` / `BroadcastChannel` / `visibilitychange`）及「全部題庫」一鍵 QR 碼／同步連結橋接。
  - 詳細設定請參閱 [`FIREBASE_SETUP.md`](./FIREBASE_SETUP.md) 與 [`firestore.rules`](./firestore.rules)。
- **暖紙文具風格介面**：米白暖紙質感、單行練習簿格線與朱砂紅筆批改印章。
- **三語語音朗讀＋讀出標點**：粵語 (`zh-HK`)、英文 (`en-GB`/`en-US`)、普通話 (`zh-CN`) 系統語音，自動讀出標點符號並加入自然停頓。
- **紙筆默書與即時輸入雙模式**：紙筆核對表＋即時輸入 LCS 紅筆字詞比對。
- **錯字重默庫**：自動收錄答錯詞句、累計錯誤次數與記字備忘，一鍵重默直至掌握。
- **本地離線 QR Code 掃碼分享**：內置本地 `qrcode.js` + `Deflate` 壓縮與 `jsQR` 解碼，支援單個題庫分享及全部題庫同步包。
- **影相高對比增強＋Tesseract.js 繁英雙語 OCR**：Canvas 高對比去黃銳化／自動 Otsu 二值化＋`chi_tra+eng` 雙語辨識。

## 題庫儲存位置說明 / Where Word Lists Are Stored

- **未登入（訪客模式）**：儲存於當前裝置瀏覽器的 `localStorage`（不同裝置或 iOS Safari 與主畫面 PWA 之間彼此隔離）。
- **已登入（Firebase 雲端模式）**：儲存於您的 Firebase 專案 **Cloud Firestore**（非 Google Drive 空間），並保留本機離線快取；網頁版與已安裝 PWA 即時雙向同步。

## 本機預覽

```bash
python3 -m http.server 8080
```
