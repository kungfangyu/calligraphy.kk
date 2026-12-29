// 以假的 Google API 在本機執行 orderConfirmation.gs，驗證寄信邏輯並輸出信件預覽。
// 執行：npm run test:email

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(dir, '..', 'orderConfirmation.gs'), 'utf8');

const HEADERS = ['時間戳記', '姓名', '電話', 'Email', '全家或711店到店名 / Store Name', '訂單明細', '總金額', '帳號末五碼', '匯款日期', '備註', '已確認', '寄信時間'];
const COL_CONFIRMED = HEADERS.indexOf('已確認') + 1;
const COL_SENT_AT = HEADERS.indexOf('寄信時間') + 1;

const sampleRow = (overrides = {}) => {
  const row = {
    時間戳記: '2026/12/29 10:00:00',
    姓名: '王小明',
    電話: '0912-345-678',
    Email: 'customer@example.com',
    '全家或711店到店名 / Store Name': '全家-信義店',
    訂單明細: '春聯 (A4) x 2 - $120\n福字斗方 (20x20cm) x 1 - $80\n\n總計: $260',
    總金額: 260,
    帳號末五碼: '12345',
    匯款日期: '2026-12-28',
    備註: '',
    已確認: false,
    寄信時間: '',
    ...overrides,
  };
  return HEADERS.map((h) => row[h]);
};

function createEnv(rows, { quota = 100, sendError = null, logoStatus = 200, headers = HEADERS, maxRows = 1000, maxColumns = 26 } = {}) {
  const data = [headers.slice(), ...rows];
  const sent = [];
  const checkboxRanges = [];
  const scriptProperties = {};
  let maxCols = maxColumns;

  const range = (row, col, numRows = 1, numCols = 1) => ({
    getSheet: () => sheet,
    getRow: () => row,
    getColumn: () => col,
    getNumRows: () => numRows,
    getNumColumns: () => numCols,
    getValue: () => data[row - 1][col - 1],
    getValues: () => data.slice(row - 1, row - 1 + numRows).map((r) => r.slice(col - 1, col - 1 + numCols)),
    setValue(value) {
      data[row - 1][col - 1] = value;
      return this;
    },
    setNumberFormat() {
      return this;
    },
    insertCheckboxes() {
      checkboxRanges.push({ row, col, numRows });
      return this;
    },
  });

  const sheet = {
    getName: () => '表單回應 1',
    getRange: range,
    getLastColumn: () => {
      const header = data[0];
      let last = header.length;
      while (last > 0 && (header[last - 1] === undefined || header[last - 1] === '')) last--;
      return last;
    },
    getMaxRows: () => maxRows,
    getMaxColumns: () => maxCols,
    insertColumnsAfter: (after, count) => {
      maxCols += count;
    },
    getParent: () => ({ getUrl: () => 'https://docs.google.com/spreadsheets/d/test' }),
  };

  const context = vm.createContext({
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({ getSheetByName: (name) => (name === '表單回應 1' ? sheet : null) }),
    },
    MailApp: {
      getRemainingDailyQuota: () => quota,
      sendEmail: (options) => {
        if (sendError) throw new Error(sendError);
        sent.push(options);
      },
    },
    UrlFetchApp: {
      fetch: () => ({
        getResponseCode: () => logoStatus,
        getBlob: () => ({ setName: (name) => ({ name }) }),
      }),
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => scriptProperties[key] ?? null }) },
    LockService: { getDocumentLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { formatDate: () => '2026/12/29 14:30' },
    Session: {
      getScriptTimeZone: () => 'Asia/Taipei',
      getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }),
    },
    Logger: { log: () => {} },
  });
  vm.runInContext(source, context);

  // 模擬在試算表勾選「已確認」：先改值，再觸發 onEdit
  const tick = (firstRow, numRows = 1) => {
    for (let r = firstRow; r < firstRow + numRows; r++) data[r - 1][COL_CONFIRMED - 1] = true;
    context.onEditInstallable({ range: range(firstRow, COL_CONFIRMED, numRows, 1) });
  };
  const cell = (row, col) => data[row - 1][col - 1];

  // 模擬顧客送出表單：新增一列後觸發 onFormSubmit
  const submit = (row) => {
    data.push(row);
    context.onFormSubmitInstallable({ range: range(data.length, 1, 1, HEADERS.length) });
  };

  return { context, data, sent, tick, submit, cell, range, checkboxRanges, scriptProperties, getMaxColumns: () => maxCols };
}

const fakeScriptApp = () => {
  const builder = { onEdit: () => ({ create() {} }), onFormSubmit: () => ({ create() {} }) };
  return { getProjectTriggers: () => [], newTrigger: () => ({ forSpreadsheet: () => builder }) };
};

const tests = {
  '勾選後寄出信件並寫入寄信時間'() {
    const env = createEnv([sampleRow()]);
    env.tick(2);
    assert.equal(env.sent.length, 1);
    assert.equal(env.sent[0].to, 'customer@example.com');
    assert.equal(env.sent[0].subject, '【calligraphy.kk】訂單成立通知');
    assert.equal(env.sent[0].name, 'calligraphy.kk');
    assert.equal(env.cell(2, COL_SENT_AT), '2026/12/29 14:30');
  },

  '已寄過的訂單重新勾選不會重複寄'() {
    const env = createEnv([sampleRow({ 寄信時間: '2026/12/28 09:00' })]);
    env.tick(2);
    assert.equal(env.sent.length, 0);
  },

  '一次勾選多列會逐列寄出'() {
    const env = createEnv([sampleRow(), sampleRow({ Email: 'second@example.com' })]);
    env.tick(2, 2);
    assert.deepEqual(env.sent.map((m) => m.to), ['customer@example.com', 'second@example.com']);
  },

  '取消勾選不會寄信'() {
    const env = createEnv([sampleRow()]);
    env.context.onEditInstallable({ range: env.range(2, COL_CONFIRMED) });
    assert.equal(env.sent.length, 0);
  },

  '編輯其他欄位不會寄信'() {
    const env = createEnv([sampleRow({ 已確認: true })]);
    env.context.onEditInstallable({ range: env.range(2, 2) });
    assert.equal(env.sent.length, 0);
  },

  'Email 格式錯誤會寫入錯誤並取消勾選'() {
    const env = createEnv([sampleRow({ Email: 'bad-email' })]);
    env.tick(2);
    assert.equal(env.sent.length, 0);
    assert.equal(env.cell(2, COL_CONFIRMED), false);
    assert.match(env.cell(2, COL_SENT_AT), /^錯誤：Email 格式不正確/);
  },

  '修正錯誤後重新勾選可以重寄'() {
    const env = createEnv([sampleRow({ 寄信時間: '錯誤：Email 格式不正確（bad-email）' })]);
    env.tick(2);
    assert.equal(env.sent.length, 1);
    assert.equal(env.cell(2, COL_SENT_AT), '2026/12/29 14:30');
  },

  '寄信配額用完會寫入錯誤'() {
    const env = createEnv([sampleRow()], { quota: 0 });
    env.tick(2);
    assert.equal(env.sent.length, 0);
    assert.match(env.cell(2, COL_SENT_AT), /配額已用完/);
  },

  '寄信失敗會寫入錯誤並取消勾選'() {
    const env = createEnv([sampleRow()], { sendError: 'Service unavailable' });
    env.tick(2);
    assert.equal(env.cell(2, COL_CONFIRMED), false);
    assert.equal(env.cell(2, COL_SENT_AT), '錯誤：Service unavailable');
  },

  '信件內容包含必要資訊且不重複顯示總計'() {
    const env = createEnv([sampleRow()]);
    env.tick(2);
    const { body, htmlBody } = env.sent[0];
    for (const text of ['王小明', '春聯 (A4) x 2', '福字斗方', 'NT$ 260', '全家-信義店', '10 個工作日', '@calligraphy.kk']) {
      assert.ok(body.includes(text), `純文字信件缺少「${text}」`);
      assert.ok(htmlBody.includes(text), `HTML 信件缺少「${text}」`);
    }
    assert.ok(body.trimEnd().endsWith('謝謝您喜歡我的作品\ncalligraphy.kk'));
    assert.ok(htmlBody.includes('謝謝您喜歡我的作品'));
    assert.ok(!body.includes('總計'));
  },

  '信件以內嵌圖片附上 logo'() {
    const env = createEnv([sampleRow()]);
    env.tick(2);
    assert.equal(env.sent[0].inlineImages.logo.name, 'logo.jpg');
    assert.ok(env.sent[0].htmlBody.includes('src="cid:logo"'));
  },

  '抓不到 logo 時照常寄信，只是不放 logo'() {
    const env = createEnv([sampleRow()], { logoStatus: 404 });
    env.tick(2);
    assert.equal(env.sent.length, 1);
    assert.equal(env.sent[0].inlineImages, undefined);
    assert.ok(!env.sent[0].htmlBody.includes('cid:logo'));
    assert.equal(env.cell(2, COL_SENT_AT), '2026/12/29 14:30');
  },

  '顧客資料中的 HTML 會被轉義'() {
    const env = createEnv([sampleRow({ 姓名: '<script>alert(1)</script>' })]);
    env.tick(2);
    assert.ok(!env.sent[0].htmlBody.includes('<script>'));
    assert.ok(env.sent[0].htmlBody.includes('&lt;script&gt;'));
  },

  '顧客送出表單時寄新訂單通知給賣家'() {
    const env = createEnv([]);
    env.submit(sampleRow());
    assert.equal(env.sent.length, 1);
    const mail = env.sent[0];
    assert.equal(mail.to, 'owner@example.com');
    assert.equal(mail.subject, '【新訂單】王小明 NT$ 260');
    assert.equal(mail.replyTo, 'customer@example.com');
    for (const text of ['0912-345-678', '全家-信義店', '12345', '2026-12-28', '春聯 (A4) x 2', 'https://docs.google.com/spreadsheets/d/test']) {
      assert.ok(mail.body.includes(text), `通知信缺少「${text}」`);
      assert.ok(mail.htmlBody.includes(text), `HTML 通知信缺少「${text}」`);
    }
  },

  '新訂單通知不會寄給顧客，也不會改動已確認與寄信時間'() {
    const env = createEnv([]);
    env.submit(sampleRow());
    assert.ok(env.sent.every((m) => m.to !== 'customer@example.com'));
    assert.equal(env.cell(2, COL_CONFIRMED), false);
    assert.equal(env.cell(2, COL_SENT_AT), '');
  },

  '設定 NOTIFY_EMAIL 時新訂單通知寄到指定信箱'() {
    const env = createEnv([]);
    vm.runInContext("CONFIG.NOTIFY_EMAIL = 'shop@example.com'", env.context);
    env.submit(sampleRow());
    assert.equal(env.sent[0].to, 'shop@example.com');
  },

  '匯款日期為日期格式時會轉成 yyyy/MM/dd'() {
    const env = createEnv([]);
    env.context.Utilities.formatDate = (date, tz, pattern) => (pattern === 'yyyy/MM/dd' ? '2026/12/28' : '2026/12/29 14:30');
    env.submit(sampleRow({ 匯款日期: new Date('2026-12-28T00:00:00+08:00') }));
    assert.ok(env.sent[0].body.includes('匯款日期：2026/12/28'));
  },

  '顧客 Email 格式錯誤時通知信不設定回覆地址'() {
    const env = createEnv([]);
    env.submit(sampleRow({ Email: 'bad-email' }));
    assert.equal(env.sent.length, 1);
    assert.equal(env.sent[0].replyTo, undefined);
  },

  '找不到欄位時 setupTrigger 會提示欄位名稱'() {
    const env = createEnv([]);
    env.data[0][HEADERS.indexOf('電話')] = '手機';
    env.context.ScriptApp = fakeScriptApp();
    assert.throws(() => env.context.setupTrigger(), /找不到欄位「電話」/);
  },

  'setupTrigger 自動補上缺少的「已確認」「寄信時間」欄位與勾選框'() {
    const formHeaders = HEADERS.slice(0, 10);
    const env = createEnv([], { headers: formHeaders, maxRows: 1000, maxColumns: 10 });
    env.context.ScriptApp = fakeScriptApp();
    env.context.setupTrigger();
    assert.equal(env.cell(1, 11), '已確認');
    assert.equal(env.cell(1, 12), '寄信時間');
    assert.equal(env.getMaxColumns(), 12);
    assert.deepEqual(env.checkboxRanges, [{ row: 2, col: 11, numRows: 999 }]);
  },

  'setupTrigger 遇到已存在的欄位不會重複新增'() {
    const env = createEnv([sampleRow({ 已確認: true })]);
    env.context.ScriptApp = fakeScriptApp();
    env.context.setupTrigger();
    assert.deepEqual(env.data[0], HEADERS);
    assert.equal(env.cell(2, COL_CONFIRMED), true);
    assert.deepEqual(env.checkboxRanges, [{ row: 2, col: COL_CONFIRMED, numRows: 999 }]);
  },

  '新訂單進來時會在該列補上勾選框'() {
    const env = createEnv([sampleRow()]);
    env.submit(sampleRow());
    assert.deepEqual(env.checkboxRanges, [{ row: 3, col: COL_CONFIRMED, numRows: 1 }]);
  },

  '專案沒有連到試算表時 setupTrigger 顯示清楚的錯誤'() {
    const env = createEnv([]);
    env.context.SpreadsheetApp.getActiveSpreadsheet = () => null;
    env.context.ScriptApp = fakeScriptApp();
    assert.throws(() => env.context.setupTrigger(), /沒有連到試算表/);
  },

  '指令碼屬性設定 SPREADSHEET_ID 時改用 openById 取得試算表'() {
    const env = createEnv([]);
    const ss = env.context.SpreadsheetApp.getActiveSpreadsheet();
    const opened = [];
    env.context.SpreadsheetApp.getActiveSpreadsheet = () => null;
    env.context.SpreadsheetApp.openById = (id) => {
      opened.push(id);
      return ss;
    };
    let boundTo = null;
    env.context.ScriptApp = {
      getProjectTriggers: () => [],
      newTrigger: () => ({
        forSpreadsheet: (target) => {
          boundTo = target;
          return { onEdit: () => ({ create() {} }), onFormSubmit: () => ({ create() {} }) };
        },
      }),
    };
    env.scriptProperties.SPREADSHEET_ID = ' abc123 ';
    env.context.setupTrigger();
    assert.ok(opened.every((id) => id === 'abc123') && opened.length > 0);
    assert.equal(boundTo, ss);
  },

  'setupTrigger 建立編輯與表單送出兩個觸發器，並移除舊的'() {
    const env = createEnv([]);
    const created = [];
    const deleted = [];
    const oldTriggers = ['onEditInstallable', 'onFormSubmitInstallable', 'otherHandler'].map((h) => ({ getHandlerFunction: () => h }));
    env.context.ScriptApp = {
      getProjectTriggers: () => oldTriggers,
      deleteTrigger: (t) => deleted.push(t.getHandlerFunction()),
      newTrigger: (handler) => ({
        forSpreadsheet: () => ({
          onEdit: () => ({ create: () => created.push(handler + ':edit') }),
          onFormSubmit: () => ({ create: () => created.push(handler + ':formSubmit') }),
        }),
      }),
    };
    env.context.setupTrigger();
    assert.deepEqual(deleted, ['onEditInstallable', 'onFormSubmitInstallable']);
    assert.deepEqual(created, ['onEditInstallable:edit', 'onFormSubmitInstallable:formSubmit']);
  },

  'sendTestEmail 寄到擁有者信箱且不修改試算表'() {
    const env = createEnv([sampleRow()]);
    const before = JSON.stringify(env.data);
    env.context.sendTestEmail();
    assert.equal(env.sent[0].to, 'owner@example.com');
    assert.equal(JSON.stringify(env.data), before);
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${name}\n    ${err.message}`);
  }
}

const previewEnv = createEnv([sampleRow()]);
previewEnv.tick(2);
const previewPath = path.join(dir, 'preview.html');
// 預覽時把內嵌圖片換成專案裡的 logo 檔
const previewHtml = previewEnv.sent[0].htmlBody.replace('cid:logo', '../../public/logo.jpg');
fs.writeFileSync(previewPath, `<!doctype html><meta charset="utf-8"><title>${previewEnv.sent[0].subject}</title>${previewHtml}`);

console.log(`\n${Object.keys(tests).length - failed} 通過，${failed} 失敗`);
console.log(`信件預覽：${previewPath}`);
process.exit(failed ? 1 : 0);
