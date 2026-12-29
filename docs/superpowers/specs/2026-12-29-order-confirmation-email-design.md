# 訂單成立信自動寄送 — 設計

## 目標

賣家在 Google Sheet 核對匯款無誤、勾選「已確認」後，自動寄出「訂單成立」信給顧客。

## 現況

- 網站為純前端 Vite + React，無後端。
- `components/OrderForm.tsx` 以隱藏 iframe POST 到 Google Form，Form 回應寫入 Google Sheet。
- 前端說明文字已承諾「確認成功後會寄信通知」。

## 方案

採用綁定於 Form 回應試算表的 Google Apps Script，透過可安裝的 `onEdit` 觸發器呼叫 `MailApp` 寄信。

不採用：
- 自訂選單手動寄送 — 步驟多，容易漏寄。
- Zapier / Make / Form Mule — 需額外帳號、免費額度有限、版面彈性低。

## 試算表調整

在 Form 回應工作表最右側新增兩欄（Form 新增回應時不會覆寫這兩欄）：

| 欄位標題 | 內容 |
| --- | --- |
| 已確認 | 勾選框（插入 > 勾選框） |
| 寄信時間 | 由腳本寫入寄送時間或錯誤訊息 |

## 腳本行為

檔案：`google-apps-script/orderConfirmation.gs`（存於 repo 做版本控管，實際貼到 Apps Script 編輯器執行）。

1. 最上方 `CONFIG` 區塊定義：工作表名稱、各欄位標題（依 Form 實際題目：姓名、電話、Email、`全家或711店到店名 / Store Name`、訂單明細、總金額、帳號末五碼、匯款日期、備註，以及已確認、寄信時間）、寄件者顯示名稱 `calligraphy.kk`、信件主旨。
2. 欄位以「標題文字」查找欄號，不依賴固定欄序。
3. `onEditInstallable(e)`：
   - 僅處理目標工作表、「已確認」欄、標題列以下、值變為 `TRUE` 的編輯。
   - 支援一次勾選多列（逐列處理 `e.range`）。
   - 「寄信時間」已有寄送紀錄則略過，避免重複寄送。
   - 讀取該列資料，組出 HTML 與純文字信件，以 `MailApp.sendEmail` 寄出。
   - 成功：「寄信時間」寫入 `yyyy/MM/dd HH:mm` 時間。
   - 失敗（Email 格式錯誤、配額用盡、例外）：「寄信時間」寫入 `錯誤：<訊息>`，並取消勾選，修正後可重新勾選重寄。
4. `setupTrigger()`：一次性執行，建立可安裝觸發器（先刪除同名舊觸發器避免重複）。
5. `sendTestEmail()`：寄一封以第 2 列資料組成的測試信到腳本擁有者信箱，用於驗證版面。

## 信件內容

- 主旨：`【calligraphy.kk】訂單成立通知`
- 內文：顧客姓名、訂單明細（沿用 Form 中「訂單內容」原文，換行轉 `<br>`）、總金額、取貨門市、「商品將於 10 個工作日內寄出」、聯絡方式 IG @calligraphy.kk，信末結語「謝謝您喜歡我的作品」。
- 樣式：簡約米白底、深灰文字、襯線字體，呼應網站風格；所有使用者資料經 HTML escape。
- 寄件者：試算表擁有者的 Gmail，顯示名稱 `calligraphy.kk`。

## 新訂單通知（寄給賣家）

- `onFormSubmitInstallable(e)`：可安裝的表單送出觸發器，由 `setupTrigger()` 一併建立。
- 讀取新增列的姓名、電話、Email、門市、總金額、帳號末五碼、匯款日期、備註、訂單明細，寄到 `CONFIG.NOTIFY_EMAIL`（留空則寄給腳本擁有者）。
- 主旨：`【新訂單】<姓名> NT$ <總金額>`；回覆地址設為顧客 Email（格式正確時），內附試算表連結。
- 不修改「已確認」與「寄信時間」。寄送失敗時直接拋出錯誤，由 Google 的觸發器失敗通知告知擁有者。
- `sendTestNotification()`：以第 2 列資料寄測試通知。

## 限制

- 一般 Gmail 帳號 `MailApp` 每日約 100 封收件人配額。
- 首次執行 `setupTrigger()` 需授權寄信與試算表存取權限。

## 前端

`OrderForm.tsx` 送單流程不變。僅確認現有文案與新流程一致（「匯款確認成功後會寄信通知」），必要時微調送出成功頁文字。

## 驗證

- 執行 `sendTestEmail()` 檢查信件版面。
- 於測試列勾選「已確認」，確認收到信且「寄信時間」寫入；再取消並重新勾選，確認不重複寄送。
- 填入錯誤 Email 的測試列，確認寫入錯誤訊息並自動取消勾選。

## 部署文件

`google-apps-script/README.md`：說明新增欄位、貼上腳本、修改 `CONFIG`、執行 `setupTrigger()` 授權、測試步驟。
