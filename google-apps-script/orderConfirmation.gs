/**
 * 訂單通知信自動寄送
 *
 * - 顧客送出表單時，寄新訂單通知給賣家，方便核對匯款。
 * - 在 Form 回應試算表勾選「已確認」後，寄訂單成立信給顧客。
 * 部署步驟請見同資料夾的 README.md。
 */

// 若專案是在 script.google.com 另外建立、沒有連到試算表，
// 請在「專案設定 > 指令碼屬性」新增此屬性，值為試算表網址中 /d/ 與 /edit 之間的 ID。
// 不寫在程式碼裡，避免試算表 ID 隨 repo 公開。
const SPREADSHEET_ID_PROPERTY = 'SPREADSHEET_ID';

const CONFIG = {
  // Form 回應所在的工作表名稱
  SHEET_NAME: '表單回應 1',

  // 標題列中的欄位名稱，需與試算表第一列完全相同
  HEADERS: {
    name: '姓名',
    phone: '電話',
    email: 'Email',
    address: '全家或711店到店名 / Store Name',
    orderDetails: '訂單明細',
    totalAmount: '總金額',
    bankLast5: '帳號末五碼',
    remittanceDate: '匯款日期',
    message: '備註',
    confirmed: '已確認',
    sentAt: '寄信時間',
  },

  SENDER_NAME: 'calligraphy.kk',
  LOGO_URL: 'https://calligraphy-kk.vercel.app/logo.jpg',
  SUBJECT: '【calligraphy.kk】訂單成立通知',
  ERROR_PREFIX: '錯誤：',

  // 新訂單通知的收件信箱，留空則寄給試算表擁有者（執行 setupTrigger 的帳號）
  NOTIFY_EMAIL: '',
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 可安裝的表單送出觸發器進入點，由 setupTrigger() 建立。
 * 寄送失敗時直接拋出錯誤，Google 會寄觸發器執行失敗通知給擁有者。
 */
function onFormSubmitInstallable(e) {
  const sheet = e.range.getSheet();
  if (sheet.getName() !== CONFIG.SHEET_NAME) return;

  const columns = getColumnIndexes_(sheet);
  const row = e.range.getRow();
  sheet.getRange(row, columns.confirmed).insertCheckboxes();
  const order = readOrder_(sheet, row, columns);
  sendNewOrderNotification_(order, sheet.getParent().getUrl());
}

/**
 * 可安裝的 onEdit 觸發器進入點，由 setupTrigger() 建立。
 * 簡單觸發器 onEdit 沒有寄信權限，所以不能直接命名為 onEdit。
 */
function onEditInstallable(e) {
  const range = e.range;
  const sheet = range.getSheet();
  if (sheet.getName() !== CONFIG.SHEET_NAME) return;

  const columns = getColumnIndexes_(sheet);
  const confirmedCol = columns.confirmed;
  const firstCol = range.getColumn();
  const lastCol = firstCol + range.getNumColumns() - 1;
  if (confirmedCol < firstCol || confirmedCol > lastCol) return;

  const lock = LockService.getDocumentLock();
  lock.waitLock(30000);
  try {
    const firstRow = Math.max(range.getRow(), 2);
    const lastRow = range.getRow() + range.getNumRows() - 1;
    for (let row = firstRow; row <= lastRow; row++) {
      processRow_(sheet, row, columns);
    }
  } finally {
    lock.releaseLock();
  }
}

/**
 * 一次性執行：補上「已確認」「寄信時間」欄位、建立可安裝觸發器，並完成寄信與試算表的授權。
 */
function setupTrigger() {
  const ss = getSpreadsheet_();
  const handlers = ['onEditInstallable', 'onFormSubmitInstallable'];
  ScriptApp.getProjectTriggers()
    .filter((t) => handlers.includes(t.getHandlerFunction()))
    .forEach((t) => ScriptApp.deleteTrigger(t));

  ScriptApp.newTrigger('onEditInstallable').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('onFormSubmitInstallable').forSpreadsheet(ss).onFormSubmit().create();

  const sheet = getSheet_();
  ensureStatusColumns_(sheet);
  // 提前檢查欄位設定，有錯會直接拋出
  getColumnIndexes_(sheet);
  Logger.log('觸發器建立完成');
}

function ensureStatusColumns_(sheet) {
  const headers = sheet
    .getRange(1, 1, 1, sheet.getLastColumn())
    .getValues()[0]
    .map((h) => String(h).trim());

  [CONFIG.HEADERS.confirmed, CONFIG.HEADERS.sentAt].forEach((title) => {
    if (headers.includes(title)) return;
    const col = headers.length + 1;
    if (col > sheet.getMaxColumns()) sheet.insertColumnsAfter(sheet.getMaxColumns(), 1);
    sheet.getRange(1, col).setValue(title);
    headers.push(title);
  });

  const confirmedCol = headers.indexOf(CONFIG.HEADERS.confirmed) + 1;
  const dataRows = sheet.getMaxRows() - 1;
  if (dataRows > 0) sheet.getRange(2, confirmedCol, dataRows, 1).insertCheckboxes();
}

/**
 * 以第 2 列的訂單資料寄一封測試信到自己的信箱，不會修改試算表。
 */
function sendTestEmail() {
  const sheet = getSheet_();
  const columns = getColumnIndexes_(sheet);
  const order = readOrder_(sheet, 2, columns);
  const me = Session.getEffectiveUser().getEmail();
  sendOrderEmail_(Object.assign({}, order, { email: me }));
  Logger.log('測試信已寄到 ' + me);
}

/**
 * 以第 2 列的訂單資料寄一封新訂單通知，確認賣家通知信的內容。
 */
function sendTestNotification() {
  const sheet = getSheet_();
  const columns = getColumnIndexes_(sheet);
  sendNewOrderNotification_(readOrder_(sheet, 2, columns), sheet.getParent().getUrl());
  Logger.log('新訂單通知已寄到 ' + getNotifyEmail_());
}

function processRow_(sheet, row, columns) {
  const confirmedCell = sheet.getRange(row, columns.confirmed);
  if (confirmedCell.getValue() !== true) return;

  const sentAtCell = sheet.getRange(row, columns.sentAt);
  const sentAt = String(sentAtCell.getValue()).trim();
  if (sentAt && !sentAt.startsWith(CONFIG.ERROR_PREFIX)) return;

  try {
    const order = readOrder_(sheet, row, columns);
    if (!EMAIL_PATTERN.test(order.email)) {
      throw new Error('Email 格式不正確（' + order.email + '）');
    }
    if (MailApp.getRemainingDailyQuota() < 1) {
      throw new Error('今日寄信配額已用完，請明天再勾選');
    }
    sendOrderEmail_(order);
    sentAtCell.setNumberFormat('@').setValue(
      Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy/MM/dd HH:mm')
    );
  } catch (err) {
    sentAtCell.setNumberFormat('@').setValue(CONFIG.ERROR_PREFIX + err.message);
    confirmedCell.setValue(false);
  }
}

function readOrder_(sheet, row, columns) {
  const values = sheet.getRange(row, 1, 1, sheet.getLastColumn()).getValues()[0];
  const get = (key) => {
    const value = values[columns[key] - 1];
    // 表單的日期題在試算表中會是 Date
    if (Object.prototype.toString.call(value) === '[object Date]') {
      return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy/MM/dd');
    }
    return String(value ?? '').trim();
  };
  return {
    name: get('name'),
    phone: get('phone'),
    email: get('email'),
    address: get('address'),
    // 前端會在訂單內容末尾附上「總計」，信件另外顯示總金額，這裡去掉避免重複
    orderDetails: get('orderDetails').replace(/\n*總計:.*$/, ''),
    totalAmount: get('totalAmount'),
    bankLast5: get('bankLast5'),
    remittanceDate: get('remittanceDate'),
    message: get('message'),
  };
}

function getNotifyEmail_() {
  return CONFIG.NOTIFY_EMAIL || Session.getEffectiveUser().getEmail();
}

function sendNewOrderNotification_(order, sheetUrl) {
  const fields = [
    ['姓名', order.name],
    ['電話', order.phone],
    ['Email', order.email],
    ['取貨門市', order.address],
    ['總金額', 'NT$ ' + order.totalAmount],
    ['帳號末五碼', order.bankLast5],
    ['匯款日期', order.remittanceDate],
    ['備註', order.message],
  ];

  const body = [
    '收到一筆新訂單，請核對匯款後在試算表勾選「已確認」寄出訂單成立信。',
    '',
    ...fields.map(([label, value]) => label + '：' + value),
    '',
    '【訂單明細】',
    order.orderDetails,
    '',
    '試算表：' + sheetUrl,
  ].join('\n');

  const rows = fields
    .map(
      ([label, value]) => `<tr>
        <td style="padding:6px 12px 6px 0;color:#78716c;white-space:nowrap;vertical-align:top;">${label}</td>
        <td style="padding:6px 0;">${escapeHtml_(value).replace(/\n/g, '<br>')}</td>
      </tr>`
    )
    .join('');
  const htmlBody = `
<div style="font-family:sans-serif;color:#292524;font-size:14px;max-width:560px;">
  <p style="margin:0 0 16px;">收到一筆新訂單，請核對匯款後在試算表勾選「已確認」寄出訂單成立信。</p>
  <table style="border-collapse:collapse;margin-bottom:16px;">${rows}</table>
  <p style="margin:0 0 4px;font-weight:bold;">訂單明細</p>
  <p style="margin:0 0 16px;line-height:1.7;">${escapeHtml_(order.orderDetails).replace(/\n/g, '<br>')}</p>
  <p style="margin:0;"><a href="${escapeHtml_(sheetUrl)}">開啟訂單試算表</a></p>
</div>`;

  const options = {
    to: getNotifyEmail_(),
    subject: '【新訂單】' + order.name + ' NT$ ' + order.totalAmount,
    name: CONFIG.SENDER_NAME,
    body: body,
    htmlBody: htmlBody,
  };
  if (EMAIL_PATTERN.test(order.email)) options.replyTo = order.email;
  MailApp.sendEmail(options);
}

function sendOrderEmail_(order) {
  const logo = getLogoBlob_();
  const options = {
    to: order.email,
    subject: CONFIG.SUBJECT,
    name: CONFIG.SENDER_NAME,
    body: buildPlainBody_(order),
    htmlBody: buildHtmlBody_(order, Boolean(logo)),
  };
  if (logo) options.inlineImages = { logo: logo };
  MailApp.sendEmail(options);
}

// 以內嵌圖片寄送，收件者信箱封鎖外部圖片時也能顯示；抓取失敗時照常寄信，只是不放 logo
function getLogoBlob_() {
  try {
    const response = UrlFetchApp.fetch(CONFIG.LOGO_URL, { muteHttpExceptions: true });
    if (response.getResponseCode() !== 200) return null;
    return response.getBlob().setName('logo.jpg');
  } catch (err) {
    return null;
  }
}

function buildPlainBody_(order) {
  return [
    order.name + ' 您好：',
    '',
    '我們已確認您的匯款，您的訂單正式成立。',
    '',
    '【訂單明細】',
    order.orderDetails,
    '',
    '總金額：NT$ ' + order.totalAmount,
    '取貨門市：' + order.address,
    '',
    '商品將於 10 個工作日內寄出，寄出後請留意超商取貨通知。',
    '如有任何問題，歡迎私訊 IG @calligraphy.kk。',
    '',
    '謝謝您喜歡我的作品',
    'calligraphy.kk',
  ].join('\n');
}

function buildHtmlBody_(order, hasLogo) {
  const details = escapeHtml_(order.orderDetails).replace(/\n/g, '<br>');
  const logo = hasLogo
    ? `<div style="text-align:center;margin-bottom:20px;">
      <img src="cid:logo" alt="calligraphy.kk" width="48" height="48" style="width:48px;height:48px;border-radius:50%;border:1px solid #e7e5e4;">
    </div>`
    : '';
  return `
<div style="background:#f5f5f4;padding:32px 16px;font-family:'Noto Serif TC','PMingLiU',serif;color:#292524;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e7e5e4;padding:32px;">
    ${logo}
    <h1 style="margin:0 0 24px;font-size:22px;letter-spacing:2px;text-align:center;border-bottom:1px solid #e7e5e4;padding-bottom:16px;">
      訂單成立通知
    </h1>
    <p style="margin:0 0 16px;line-height:1.8;">${escapeHtml_(order.name)} 您好：</p>
    <p style="margin:0 0 24px;line-height:1.8;">我們已確認您的匯款，您的訂單正式成立。</p>

    <div style="background:#fafaf9;border-left:4px solid #292524;padding:16px;margin-bottom:24px;">
      <p style="margin:0 0 8px;font-weight:bold;">訂單明細</p>
      <p style="margin:0;line-height:1.8;font-size:14px;">${details}</p>
    </div>

    <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:24px;">
      <tr>
        <td style="padding:8px 0;color:#78716c;">總金額</td>
        <td style="padding:8px 0;text-align:right;font-weight:bold;color:#991b1b;">NT$ ${escapeHtml_(order.totalAmount)}</td>
      </tr>
      <tr>
        <td style="padding:8px 0;color:#78716c;border-top:1px solid #f5f5f4;">取貨門市</td>
        <td style="padding:8px 0;text-align:right;border-top:1px solid #f5f5f4;">${escapeHtml_(order.address)}</td>
      </tr>
    </table>

    <p style="margin:0 0 8px;line-height:1.8;font-size:14px;">商品將於 10 個工作日內寄出，寄出後請留意超商取貨通知。</p>
    <p style="margin:0 0 32px;line-height:1.8;font-size:14px;">如有任何問題，歡迎私訊 IG <a href="https://www.instagram.com/calligraphy.kk/" style="color:#292524;">@calligraphy.kk</a>。</p>

    <p style="margin:0;line-height:1.8;font-size:16px;text-align:center;letter-spacing:2px;">謝謝您喜歡我的作品</p>
    <p style="margin:8px 0 0;text-align:center;color:#78716c;font-size:13px;">calligraphy.kk</p>
  </div>
</div>`;
}

function getSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty(SPREADSHEET_ID_PROPERTY);
  if (id) return SpreadsheetApp.openById(id.trim());
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error(
      '這個 Apps Script 專案沒有連到試算表。請從訂單試算表的「擴充功能 > Apps Script」開啟專案並貼上腳本，或在「專案設定 > 指令碼屬性」新增 ' +
        SPREADSHEET_ID_PROPERTY +
        '，值為試算表 ID'
    );
  }
  return ss;
}

function getSheet_() {
  const sheet = getSpreadsheet_().getSheetByName(CONFIG.SHEET_NAME);
  if (!sheet) throw new Error('找不到工作表「' + CONFIG.SHEET_NAME + '」，請確認 CONFIG.SHEET_NAME');
  return sheet;
}

function getColumnIndexes_(sheet) {
  const headers = sheet
    .getRange(1, 1, 1, sheet.getLastColumn())
    .getValues()[0]
    .map((h) => String(h).trim());
  const columns = {};
  Object.keys(CONFIG.HEADERS).forEach((key) => {
    const index = headers.indexOf(CONFIG.HEADERS[key]);
    if (index === -1) {
      throw new Error('找不到欄位「' + CONFIG.HEADERS[key] + '」，請確認 CONFIG.HEADERS 與試算表第一列一致');
    }
    columns[key] = index + 1;
  });
  return columns;
}

function escapeHtml_(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
