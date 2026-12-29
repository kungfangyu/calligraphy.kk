/**
 * 訂單成立信自動寄送
 *
 * 在 Form 回應試算表勾選「已確認」後，自動寄出訂單成立信給顧客。
 * 部署步驟請見同資料夾的 README.md。
 */

const CONFIG = {
  // Form 回應所在的工作表名稱
  SHEET_NAME: '表單回應 1',

  // 標題列中的欄位名稱，需與試算表第一列完全相同
  HEADERS: {
    name: '姓名',
    email: 'Email',
    address: '地址',
    orderDetails: '訂單內容',
    totalAmount: '總金額',
    confirmed: '已確認',
    sentAt: '寄信時間',
  },

  SENDER_NAME: 'calligraphy.kk',
  LOGO_URL: 'https://calligraphy-kk.vercel.app/logo.jpg',
  SUBJECT: '【calligraphy.kk】訂單成立通知',
  ERROR_PREFIX: '錯誤：',
};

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
 * 一次性執行：建立可安裝觸發器，並完成寄信與試算表的授權。
 */
function setupTrigger() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'onEditInstallable')
    .forEach((t) => ScriptApp.deleteTrigger(t));

  ScriptApp.newTrigger('onEditInstallable').forSpreadsheet(ss).onEdit().create();

  // 提前檢查欄位設定，有錯會直接拋出
  getColumnIndexes_(getSheet_());
  Logger.log('觸發器建立完成');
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

function processRow_(sheet, row, columns) {
  const confirmedCell = sheet.getRange(row, columns.confirmed);
  if (confirmedCell.getValue() !== true) return;

  const sentAtCell = sheet.getRange(row, columns.sentAt);
  const sentAt = String(sentAtCell.getValue()).trim();
  if (sentAt && !sentAt.startsWith(CONFIG.ERROR_PREFIX)) return;

  try {
    const order = readOrder_(sheet, row, columns);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(order.email)) {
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
  const get = (key) => String(values[columns[key] - 1] ?? '').trim();
  return {
    name: get('name'),
    email: get('email'),
    address: get('address'),
    // 前端會在訂單內容末尾附上「總計」，信件另外顯示總金額，這裡去掉避免重複
    orderDetails: get('orderDetails').replace(/\n*總計:.*$/, ''),
    totalAmount: get('totalAmount'),
  };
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

function getSheet_() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.SHEET_NAME);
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
