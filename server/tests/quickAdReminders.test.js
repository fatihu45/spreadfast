const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { quickAdsDb } = require('./helpers/quickAdsDb');
const { createQuickAdReminderSweeper } = require('../services/quickAdReminders');
const { createQuickAdReminderRouter } = require('../routes/quickAdReminders');
const { createEmailSender, renderEmail } = require('../services/emailService');
const { deliverNotification } = require('../services/emailNotifications');

const HOUR = 3600 * 1000;
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const ENV = { QUICKAD_REMINDERS_ENABLED: 'true', EMAILS_ENABLED: 'true', NODE_ENV: 'production', QUICKAD_REMINDERS_CRON_SECRET: 'cron-secret-for-tests' };
const silent = { log() {}, error() {} };
const user = (id, extra = {}) => ({ id, name: `Ada ${id}`, email: `${id}@example.test`, role: 'company', status: 'active',
  quickAdCredits: 0, quickAdsGenerated: 1, quickAdFreePreviewUsed: true, quickAdTotalCreditsPurchased: 0,
  createdAt: new Date(NOW - 200 * HOUR), ...extra });
const preview = (userId, hoursAgo, extra = {}) => ({ id: `gen-${userId}-${hoursAgo}`, userId, idempotencyKey: `k-${userId}-${hoursAgo}`, freePreview: true,
  status: 'completed', completedAt: new Date(NOW - hoursAgo * HOUR), ...extra });
async function setup(users, generations = [], env = ENV) {
  const DB = quickAdsDb(users);
  for (const g of generations) await DB.QuickAdGeneration.create(g);
  const sweeper = createQuickAdReminderSweeper({ DB, env, logger: silent });
  return { DB, sweeper, run: (at = NOW) => sweeper.run(at) };
}
const outbox = DB => DB.EmailNotification.find({});

test('flag off (default) is a complete no-op: no DB access, no timers, no mail', async () => {
  const exploding = new Proxy({}, { get() { throw new Error('DB must not be touched'); } });
  for (const env of [{}, { QUICKAD_REMINDERS_ENABLED: 'false' }, { QUICKAD_REMINDERS_ENABLED: '1' }, { ...ENV, QUICKAD_REMINDERS_ENABLED: 'TRUE' }]) {
    const sweeper = createQuickAdReminderSweeper({ DB: exploding, env, logger: silent });
    assert.deepEqual(await sweeper.run(NOW), { skipped: 'disabled' });
    sweeper.start();
  }
  const { DB, sweeper } = await setup([user('a')], [preview('a', 2)], { ...ENV, QUICKAD_REMINDERS_ENABLED: undefined });
  assert.deepEqual(await sweeper.run(NOW), { skipped: 'disabled' });
  assert.equal((await outbox(DB)).length, 0);
  assert.equal((await DB.User.findOne({ id: 'a' })).quickAdReminders, undefined);
});

test('flag off: start() arms no timer', async t => {
  const timers = [];
  t.mock.method(global, 'setInterval', (...args) => { timers.push(args); return { unref() {} }; });
  t.mock.method(global, 'setTimeout', (...args) => { timers.push(args); return { unref() {} }; });
  const off = createQuickAdReminderSweeper({ DB: {}, env: {}, logger: silent });
  off.start();
  assert.equal(timers.length, 0);
  const on = createQuickAdReminderSweeper({ DB: {}, env: ENV, logger: silent });
  on.start(); on.stop();
  assert.equal(timers.length, 2);
});

test('1 hour reminder: only inside the 1h-12h window after a completed free preview', async () => {
  const users = ['early', 'due', 'old'].map(id => user(id));
  const { DB, run } = await setup(users, [preview('early', 0.5), preview('due', 1.5), preview('old', 13)]);
  assert.deepEqual(await run(), { preview1h: 1, preview24h: 0, signupDay2: 0 });
  const rows = await outbox(DB);
  assert.deepEqual(rows.map(r => [r.kind, r.to]), [['quick_preview_reminder_1h', 'due@example.test']]);
  assert.ok((await DB.User.findOne({ id: 'due' })).quickAdReminders.preview1h);
  // "early" becomes due once it is an hour old
  assert.equal((await run(NOW + 40 * 60 * 1000)).preview1h, 1);
  assert.equal((await outbox(DB)).length, 2);
});

test('24 hour reminder window, and both reminders can go to the same person once each', async () => {
  const { DB, run } = await setup([user('a'), user('late')], [preview('a', 25), preview('late', 90)]);
  assert.equal((await run()).preview24h, 1);
  assert.deepEqual((await outbox(DB)).map(r => r.kind), ['quick_preview_reminder_24h']);
  const both = await setup([user('b')], [preview('b', 2)]);
  await both.run();
  assert.equal((await both.run(NOW + 23 * HOUR)).preview24h, 1);
  assert.deepEqual((await outbox(both.DB)).map(r => r.kind).sort(), ['quick_preview_reminder_1h', 'quick_preview_reminder_24h']);
});

test('no double send: repeated and concurrent sweeps queue one message per type', async () => {
  const { DB, run } = await setup([user('a')], [preview('a', 2)]);
  for (let i = 0; i < 3; i++) await run();
  assert.equal((await outbox(DB)).length, 1);
  // two instances racing (e.g. interval + external cron on another instance)
  const racing = await setup([user('r')], [preview('r', 2)]);
  const second = createQuickAdReminderSweeper({ DB: racing.DB, env: ENV, logger: silent });
  await Promise.all([racing.run(), second.run(NOW)]);
  assert.equal((await outbox(racing.DB)).length, 1);
});

test('overlapping runs on one sweeper are skipped while busy', async () => {
  const { sweeper } = await setup([user('a')], [preview('a', 2)]);
  const [one, two] = await Promise.all([sweeper.run(NOW), sweeper.run(NOW)]);
  assert.ok([one, two].some(r => r.skipped === 'busy'));
});

test('purchasers, credit holders, opted-out, inactive, non-Quick-Ad and email-less accounts are skipped', async () => {
  const ids = ['bought', 'credits', 'paid', 'optout', 'banned', 'admin', 'noemail', 'ok'];
  const users = [user('bought', { quickAdTotalCreditsPurchased: 3 }), user('credits', { quickAdCredits: 2 }), user('paid'),
    user('optout', { marketingOptedOut: true }), user('banned', { status: 'banned' }), user('admin', { role: 'admin' }),
    user('noemail', { email: '' }), user('ok')];
  const { DB, run } = await setup(users, ids.map(id => preview(id, 2)));
  await DB.PaystackTransaction.create({ id: 'ref1', reference: 'ref1', userId: 'paid', purpose: 'quick_ad_credits', status: 'success', creditsApplied: true, amount: 1700 });
  assert.equal((await run()).preview1h, 1);
  assert.deepEqual((await outbox(DB)).map(r => r.to), ['ok@example.test']);
});

test('a legacy campaign payment also counts as a purchase', async () => {
  const { DB, run } = await setup([user('a')], [preview('a', 2)]);
  await DB.PaystackTransaction.create({ id: 'c1', reference: 'c1', userId: 'a', purpose: 'campaign', status: 'success', amount: 20000 });
  assert.equal((await run()).preview1h, 0);
});

test('a checkout started within 2 hours defers the reminder instead of interrupting payment', async () => {
  const { DB, run } = await setup([user('a')], [preview('a', 2)]);
  await DB.PaystackTransaction.create({ id: 'p1', reference: 'p1', userId: 'a', purpose: 'quick_ad_credits', status: 'pending', amount: 1700, createdAt: new Date(NOW - 20 * 60000).toISOString() });
  assert.equal((await run()).preview1h, 0);
  assert.equal((await DB.User.findOne({ id: 'a' })).quickAdReminders, undefined);
  assert.equal((await run(NOW + 3 * HOUR)).preview1h, 1); // abandoned checkout, still inside the 12h window
});

test('a purchase between the 1h and 24h reminders stops the 24h reminder', async () => {
  const { DB, run } = await setup([user('a')], [preview('a', 2)]);
  await run();
  await DB.User.updateOne({ id: 'a' }, { $set: { quickAdTotalCreditsPurchased: 4 } });
  assert.equal((await run(NOW + 23 * HOUR)).preview24h, 0);
  assert.equal((await outbox(DB)).length, 1);
});

test('failed, pending, deleted and non-free generations do not trigger preview reminders', async () => {
  const gens = [preview('a', 2, { status: 'failed' }), preview('b', 2, { status: 'pending' }), preview('c', 2, { deletedAt: new Date(NOW) }), preview('d', 2, { freePreview: false })];
  const { DB, run } = await setup(['a', 'b', 'c', 'd'].map(id => user(id)), gens);
  assert.equal((await run()).preview1h, 0);
  assert.equal((await outbox(DB)).length, 0);
});

test('batch limit caps one sweep and the remainder goes out on the next', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const env = { ...ENV, QUICKAD_REMINDERS_BATCH_LIMIT: '2' };
  const { DB, run } = await setup(ids.map(id => user(id)), ids.map((id, i) => preview(id, 2 + i / 100)), env);
  assert.equal((await run()).preview1h, 2);
  assert.equal((await run()).preview1h, 2);
  assert.equal((await run()).preview1h, 1);
  assert.equal((await outbox(DB)).length, 5);
});

test('outside production, nothing is queued unless a test inbox is configured; disabled email does not burn markers', async () => {
  for (const env of [{ ...ENV, NODE_ENV: 'development' }, { ...ENV, EMAILS_ENABLED: 'false' }]) {
    const { DB, run } = await setup([user('a')], [preview('a', 2)], env);
    assert.deepEqual(await run(), { skipped: 'email_disabled' });
    assert.equal((await outbox(DB)).length, 0);
    assert.equal((await DB.User.findOne({ id: 'a' })).quickAdReminders, undefined);
  }
  const ok = await setup([user('a')], [preview('a', 2)], { ...ENV, NODE_ENV: 'development', EMAIL_TEST_RECIPIENT: 'me@example.test' });
  assert.equal((await ok.run()).preview1h, 1);
});

test('day-2 nudge is a separate opt-in flag and only reaches accounts that never generated anything', async () => {
  const signedUp = hoursAgo => ({ createdAt: new Date(NOW - hoursAgo * HOUR), quickAdsGenerated: 0, quickAdFreePreviewUsed: false });
  const users = [user('due', signedUp(50)), user('tooNew', signedUp(30)), user('stale', signedUp(200)), user('tried', signedUp(50)),
    user('previewed', { ...signedUp(50), quickAdFreePreviewUsed: true }), user('promo', { ...signedUp(60), role: 'promoter' })];
  const gens = [{ id: 'g-tried', userId: 'tried', idempotencyKey: 'x', freePreview: true, status: 'failed' }];
  const off = await setup(users, gens);
  assert.equal((await off.run()).signupDay2, 0);
  const { DB, run } = await setup(users, gens, { ...ENV, QUICKAD_SIGNUP_NUDGE_ENABLED: 'true' });
  assert.equal((await run()).signupDay2, 2);
  assert.deepEqual((await outbox(DB)).map(r => r.kind), ['quick_signup_nudge_48h', 'quick_signup_nudge_48h']);
  assert.equal((await run()).signupDay2, 0);
  const promo = (await outbox(DB)).find(r => r.to === 'promo@example.test');
  assert.ok(promo.text.includes('/promoter/quick-ads'));
});

test('email copy: founder voice, credits CTA, reply-to, no prices or Studios, escaped names', () => {
  const data = { name: 'Ada <b>Obi</b> Okafor', email: 'a@example.test', role: 'company' };
  for (const kind of ['quick_preview_reminder_1h', 'quick_preview_reminder_24h', 'quick_signup_nudge_48h']) {
    const mail = renderEmail(kind, data, {});
    assert.equal(mail.replyTo, 'tryspreadfast@gmail.com');
    assert.match(mail.text, /Fatihu/);
    assert.match(mail.text, /reply to this email/i);
    assert.match(mail.text, /Hi Ada,/);
    assert.ok(!/studio|₦|\$\d|NGN/i.test(mail.text.replace(/\/company\/quick-ads/g, '')), kind);
    assert.ok(!mail.html.includes('<b>Obi'));
    assert.ok(mail.html.includes('https://tryspreadfast.com/email-preferences'));
    assert.ok(!mail.html.includes('RESEND_UNSUBSCRIBE_URL'));
  }
  const first = renderEmail('quick_preview_reminder_1h', data, {});
  assert.ok(first.text.includes('https://tryspreadfast.com/quickads/credits'));
  assert.match(first.text, /watermark/);
  assert.equal(renderEmail('quick_preview_reminder_1h', data, { QUICKAD_REMINDER_REPLY_TO: 'fatihu@example.test' }).replyTo, 'fatihu@example.test');
  assert.equal(renderEmail('quick_preview_reminder_1h', data, { QUICKAD_REMINDER_REPLY_TO: 'bad <x>' }).replyTo, 'tryspreadfast@gmail.com');
  assert.match(renderEmail('quick_preview_reminder_1h', {}, {}).text, /Hi there,/);
});

test('queued reminders are delivered once through the shared sender with Reply-To and a stable idempotency key', async () => {
  const { DB, run } = await setup([user('a')], [preview('a', 2)]);
  await run(); await run();
  const sent = [];
  const resend = { emails: { send: async (message, options) => { sent.push({ message, options }); return { data: { id: 'provider-1' } }; } } };
  const sendEmail = createEmailSender({ resend, env: { NODE_ENV: 'production', EMAILS_ENABLED: 'true' }, logger: silent });
  const [row] = await outbox(DB);
  await deliverNotification(DB, row.id, sendEmail); await deliverNotification(DB, row.id, sendEmail);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message.to, 'a@example.test');
  assert.equal(sent[0].message.replyTo, 'tryspreadfast@gmail.com');
  assert.equal(sent[0].message.from, 'SpreadFast <noreply@tryspreadfast.com>');
  assert.deepEqual(sent[0].options, { idempotencyKey: `spreadfast/${row.id}` });
  // Existing mail is unchanged: no replyTo key at all
  await createEmailSender({ resend, env: { NODE_ENV: 'production', EMAILS_ENABLED: 'true' }, logger: silent })('x@example.test', 's', '<p>h</p>', 't', { idempotencyKey: 'k' });
  assert.ok(!('replyTo' in sent[1].message)); assert.deepEqual(sent[1].options, { idempotencyKey: 'k' });
});

async function withServer(env, sweeper, work) {
  const app = express(); app.use('/api/internal/quick-ad-reminders', createQuickAdReminderRouter({ sweeper, env }));
  const server = http.createServer(app); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await work(`http://127.0.0.1:${server.address().port}/api/internal/quick-ad-reminders/run`); } finally { await new Promise(resolve => server.close(resolve)); }
}
test('cron endpoint: 404 unless flag and secret are set, 401 on a wrong secret, runs a sweep with the right one', async () => {
  const calls = []; const sweeper = { run: async () => { calls.push(1); return { preview1h: 1, preview24h: 0, signupDay2: 0 }; } };
  await withServer({}, sweeper, async url => assert.equal((await fetch(url, { method: 'POST' })).status, 404));
  await withServer({ QUICKAD_REMINDERS_ENABLED: 'true' }, sweeper, async url => assert.equal((await fetch(url, { method: 'POST', headers: { 'x-cron-secret': '' } })).status, 404));
  await withServer({ QUICKAD_REMINDERS_CRON_SECRET: 's3cret' }, sweeper, async url => assert.equal((await fetch(url, { method: 'POST', headers: { 'x-cron-secret': 's3cret' } })).status, 404));
  await withServer({ QUICKAD_REMINDERS_ENABLED: 'true', QUICKAD_REMINDERS_CRON_SECRET: 's3cret' }, sweeper, async url => {
    assert.equal((await fetch(url, { method: 'POST' })).status, 401);
    assert.equal((await fetch(url, { method: 'POST', headers: { 'x-cron-secret': 'nope' } })).status, 401);
    assert.equal((await fetch(url, { method: 'GET', headers: { 'x-cron-secret': 's3cret' } })).status, 404);
    assert.equal(calls.length, 0);
    const ok = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer s3cret' } });
    assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { success: true, preview1h: 1, preview24h: 0, signupDay2: 0 });
    assert.equal((await fetch(url, { method: 'POST', headers: { 'x-cron-secret': 's3cret' } })).status, 200);
    assert.equal(calls.length, 2);
  });
});
