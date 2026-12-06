// Smoke test (optional, for developers). Needs Node + Playwright with Chromium.
// Serve the repo root on port 8765 (python -m http.server 8765), then: node tests/smoke-test.js
// Supabase calls are mocked; nothing is sent to the real database.
const { chromium, devices } = require('playwright');
const assert = (c, m) => { if (!c) { console.log("FAIL:", m); process.exitCode = 1; } else console.log("ok:", m); };
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 5'], acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => { console.log('  dialog:', d.type(), d.message().split('\n')[0]); d.type()==='prompt' ? d.accept('DELETE') : d.accept(); });
  let calls = [], mode = 'ok';
  await ctx.route('https://pqodsibfleqbzamiacgn.supabase.co/**', async r => {
    calls.push(JSON.parse(r.request().postData()));
    if (mode === 'ok') return r.fulfill({ status: 200, contentType: 'application/json', body: '"ok"' });
    if (mode === 'bad') return r.fulfill({ status: 400, contentType: 'application/json', body: '{"message":"invalid sync passphrase"}' });
    return r.abort();
  });
  const B = 'http://localhost:8765/';
  // legacy seed
  await page.goto(B + 'tests/legacy_seed.html'); await page.waitForFunction(() => document.title === 'seeded');
  await page.goto(B + 'index.html');
  await page.waitForTimeout(1500);
  assert(await page.isVisible('#setupCard'), 'setup card shown on fresh phone');
  const st = await page.evaluate(async () => ({ pass: await getSetting('syncPassphrase'), recs: await getAllRecords() }));
  assert(st.pass === 'oldpass' && st.recs.length === 1 && st.recs[0].legacyId === 1700000000000 && st.recs[0].recordId, 'legacy migrated');
  await page.fill('#interviewerIdInput', 'INT-07'); await page.fill('#passphraseInput', 'newpass');
  await page.click('#saveSetupBtn'); await page.waitForTimeout(800);
  assert(calls.length >= 1 && calls[0].p_record.respondentId === 'OLD-1', 'legacy record sent');
  assert((await page.textContent('#statusHeadline')).includes('All 1'), 'status shows all sent');
  // start via link
  await page.goto(B + '?rid=SVY-1');
  await page.waitForTimeout(800);
  assert(await page.inputValue('#respondentIdConfirm') === 'SVY-1', 'rid prefilled from link');
  assert(!page.url().includes('rid='), 'rid removed from url');
  await page.click('#startBtn');
  await page.fill('#patientName', 'Asha Test'); await page.fill('#age', '2');
  await page.check('input[name=sex][value=Female]'); await page.selectOption('#vaccine', 'BCG');
  await page.click('#menuBtn'); await page.waitForTimeout(100); await page.click('#navCurrent');
  await page.goBack(); await page.waitForTimeout(300);
  assert(await page.isVisible('#formScreen'), 'back button does not leave the form');
  await page.waitForTimeout(500);
  // simulate crash: reload
  page.removeAllListeners('dialog'); page.on('dialog', d => d.accept());
  await page.reload(); await page.waitForTimeout(1000);
  assert(await page.isVisible('#draftCard'), 'draft offered after reload');
  assert(!(await page.isVisible('#startCard')), 'start hidden while draft exists');
  await page.click('#resumeDraftBtn'); await page.waitForTimeout(300);
  assert(await page.inputValue('#patientName') === 'Asha Test' && await page.inputValue('#vaccine') === 'BCG', 'values restored');
  await page.fill('#mobile', '9876543210');
  // double tap submit
  await page.evaluate(() => { document.getElementById('submitBtn').click(); document.getElementById('submitBtn').click(); });
  await page.waitForTimeout(1200);
  const recs = await page.evaluate(() => getAllRecords());
  const r = recs.find(x => x.respondentId === 'SVY-1');
  assert(recs.filter(x => x.respondentId === 'SVY-1').length === 1, 'double tap saves once');
  assert(r.resumeCount === 1 && r.navMenuOpens === 1 && r.respondentIdSource === 'link' && r.interviewerId === 'INT-07' && r.deviceId.length === 6 && r.appVersion === 'v0.07', 'metadata present');
  assert(r.beneficiaryName === 'Asha Test' && r.mobile === '9876543210' && r.sex === 'Female' && r.beneficiaryName_responseAtMs !== '', 'values + telemetry');
  assert(await page.evaluate(() => loadDraft()) === null, 'draft cleared after save');
  assert(r.syncedAt, 'auto-synced after save');
  // failing sync
  mode = 'bad';
  await page.fill('#respondentId', 'SVY-2'); await page.fill('#respondentIdConfirm', 'SVY-2'); await page.click('#startBtn');
  await page.click('#menuBtn'); await page.click('#openInterviewerBtn'); await page.click('#endBtn');
  await page.waitForTimeout(1000);
  assert((await page.textContent('#statusHeadline')).includes('1 waiting'), 'waiting count shown');
  assert((await page.textContent('#syncError')).includes('Wrong sync password'), 'friendly error shown: ' + await page.textContent('#syncError'));
  // clear blocked while waiting
  await page.click('#supervisorTools summary'); await page.click('#clearBtn');
  await page.waitForTimeout(300); assert((await page.textContent('#metaStatus')).includes('Cannot clear'), 'clear blocked while unsent: ' + await page.textContent('#metaStatus'));
  // export
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exportBtn')]);
  const fs = require('fs'); const p = await dl.path(); const csv = fs.readFileSync(p, 'utf8');
  const hdr = csv.split('\r\n')[0];
  assert(!/"0"/.test(hdr) && !csv.includes('newpass') && csv.split('\r\n').filter(Boolean).length === 4, 'csv clean: ' + dl.suggestedFilename());
  console.log('  header:', hdr.slice(0, 200));
  // fix & clear
  mode = 'ok';
  await page.click('#syncNowBtn'); await page.waitForTimeout(800);
  assert((await page.textContent('#statusHeadline')).includes('All 3'), 'resend works');
  const [dl2] = await Promise.all([page.waitForEvent('download'), (async () => { page.removeAllListeners('dialog'); page.on('dialog', d => d.type()==='prompt' ? d.accept('delete') : d.accept()); await page.click('#clearBtn'); })()]);
  await page.waitForTimeout(500);
  assert((await page.evaluate(() => recordCounts())).total === 0, 'clear works after backup');
  assert(await page.evaluate(() => getSetting('interviewerId')) === 'INT-07', 'setup kept after clear');
  // offline
  await page.reload(); await page.waitForTimeout(1500);
  const ctl = await page.evaluate(() => !!navigator.serviceWorker.controller);
  await ctx.setOffline(true);
  await page.goto(B + '?rid=X-9'); await page.waitForTimeout(800);
  assert(ctl && await page.isVisible('#startCard') && await page.inputValue('#respondentId') === 'X-9', 'loads offline with rid link');
  assert(errors.length === 0, 'no page errors ' + errors.join('|'));
  await page.screenshot({ path: '/tmp/home.png' });
  await ctx.setOffline(false);
  await page.fill('#respondentIdConfirm', 'X-9'); await page.click('#startBtn'); await page.click('#menuBtn'); await page.waitForTimeout(200);
  await page.screenshot({ path: '/tmp/menu.png' });
  await page.click('#openInterviewerBtn'); await page.waitForTimeout(200);
  await page.screenshot({ path: '/tmp/iv.png' });
  await browser.close();
})();
