const { enqueueEmail } = require('./emailNotifications');
const { emailEnabled } = require('./emailService');
const { canUseQuickAds } = require('./quickAdAccess');

const HOUR = 60 * 60 * 1000;
// Each type is only sent inside [min, max] hours after its trigger. The upper bound stops a
// first-time enable (or a long outage) from emailing people about something weeks old.
const TYPES = {
  preview1h: { kind: 'quick_preview_reminder_1h', minAge: 1 * HOUR, maxAge: 12 * HOUR },
  preview24h: { kind: 'quick_preview_reminder_24h', minAge: 24 * HOUR, maxAge: 72 * HOUR },
  signupDay2: { kind: 'quick_signup_nudge_48h', minAge: 48 * HOUR, maxAge: 96 * HOUR }
};
const CHECKOUT_GRACE = 2 * HOUR;
const SWEEP_INTERVAL_MS = 15 * 60 * 1000;

const remindersEnabled = (env = process.env) => env.QUICKAD_REMINDERS_ENABLED === 'true';
const signupNudgeEnabled = (env = process.env) => remindersEnabled(env) && env.QUICKAD_SIGNUP_NUDGE_ENABLED === 'true';
function batchLimit(env = process.env) {
  const n = Number.parseInt(env.QUICKAD_REMINDERS_BATCH_LIMIT, 10);
  return Number.isSafeInteger(n) ? Math.min(100, Math.max(1, n)) : 20;
}
const plain = doc => (doc?.toObject ? doc.toObject() : doc);
const count = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);

// Why a user must not get this reminder right now. null means eligible. 'defer' keeps the
// reminder available for a later sweep; every other reason is final for the current window.
function ineligibleReason(user, type) {
  if (!user) return 'missing';
  if (!user.email || typeof user.email !== 'string') return 'no_email';
  if (!canUseQuickAds(user.role)) return 'role';
  if (user.status && user.status !== 'active') return 'inactive';
  if (user.marketingOptedOut === true) return 'opted_out';
  if (count(user.quickAdTotalCreditsPurchased) > 0 || count(user.quickAdCredits) > 0) return 'purchaser';
  if (user.quickAdReminders?.[type]) return 'already_sent';
  return null;
}

// Any successful payment ever (Quick Ads credits or legacy campaign) means a paying customer.
async function purchaseState(DB, userId, now) {
  const rows = await DB.PaystackTransaction.find({ userId });
  let pending = false;
  for (const row of rows.map(plain)) {
    if (row.creditsApplied === true || row.status === 'success' || row.verifiedAt) return 'purchased';
    const created = Date.parse(row.createdAt);
    if (row.status === 'pending' && Number.isFinite(created) && now - created < CHECKOUT_GRACE) pending = true;
  }
  return pending ? 'checkout_in_progress' : 'none';
}

// The outbox row and the sent-marker commit together or not at all. The outbox id is derived from
// kind + user, and the marker update only matches while unset, so concurrent sweeps cannot double-send.
async function sendReminder(DB, userId, type, now, env) {
  const { kind } = TYPES[type];
  return DB.withTransaction(async tx => {
    const user = plain(await tx.User.findOne({ id: userId }));
    if (ineligibleReason(user, type)) return false;
    const claim = await tx.User.updateOne({ id: userId, [`quickAdReminders.${type}`]: { $exists: false } },
      { $set: { [`quickAdReminders.${type}`]: new Date(now) } });
    if (!claim.matchedCount) return false;
    await enqueueEmail(tx, kind, userId, user, {}, env);
    return true;
  });
}

async function candidateFromUser(DB, user, type, now) {
  const reason = ineligibleReason(user, type);
  if (reason) return false;
  return (await purchaseState(DB, user.id, now)) === 'none';
}

async function sweepPreviews(DB, type, now, env, budget) {
  const { minAge, maxAge } = TYPES[type];
  const generations = await DB.QuickAdGeneration.find({
    freePreview: true, status: 'completed', deletedAt: { $exists: false },
    completedAt: { $gte: new Date(now - maxAge), $lte: new Date(now - minAge) }
  }).sort({ completedAt: 1 }).limit(batchLimit(env) * 10);
  let sent = 0;
  const seen = new Set();
  for (const row of generations.map(plain)) {
    if (sent >= budget) break;
    if (seen.has(row.userId)) continue;
    seen.add(row.userId);
    const user = plain(await DB.User.findOne({ id: row.userId }));
    if (!(await candidateFromUser(DB, user, type, now))) continue;
    if (await sendReminder(DB, user.id, type, now, env)) sent++;
  }
  return sent;
}

async function sweepSignups(DB, now, env, budget) {
  const type = 'signupDay2', { minAge, maxAge } = TYPES[type];
  const users = await DB.User.find({
    createdAt: { $gte: new Date(now - maxAge), $lte: new Date(now - minAge) },
    role: { $in: ['company', 'promoter'] }, quickAdFreePreviewUsed: { $ne: true },
    'quickAdReminders.signupDay2': { $exists: false }
  }).sort({ createdAt: 1 }).limit(batchLimit(env) * 10);
  let sent = 0;
  for (const user of users.map(plain)) {
    if (sent >= budget) break;
    if (count(user.quickAdsGenerated) > 0) continue;
    // Any job, even a failed or cancelled one, means they have already tried the product.
    if (await DB.QuickAdGeneration.findOne({ userId: user.id })) continue;
    if (!(await candidateFromUser(DB, user, type, now))) continue;
    if (await sendReminder(DB, user.id, type, now, env)) sent++;
  }
  return sent;
}

function createQuickAdReminderSweeper({ DB, ready = () => true, env = process.env, logger = console }) {
  let busy = false, timer = null, first = null;
  async function run(now = Date.now()) {
    if (!remindersEnabled(env)) return { skipped: 'disabled' };
    if (!ready()) return { skipped: 'not_ready' };
    // Do not burn a user's one-time marker when the message would only be suppressed or retried forever.
    if (!emailEnabled(env) || (env.NODE_ENV !== 'production' && !env.EMAIL_TEST_RECIPIENT)) return { skipped: 'email_disabled' };
    if (busy) return { skipped: 'busy' };
    busy = true;
    const result = { preview1h: 0, preview24h: 0, signupDay2: 0 };
    try {
      let budget = batchLimit(env);
      for (const type of ['preview1h', 'preview24h']) { result[type] = await sweepPreviews(DB, type, now, env, budget); budget -= result[type]; }
      if (signupNudgeEnabled(env) && budget > 0) result.signupDay2 = await sweepSignups(DB, now, env, budget);
      if (result.preview1h + result.preview24h + result.signupDay2) logger.log('[Quick Ad reminders] Queued', result);
      return { ...result };
    } catch {
      logger.error('[Quick Ad reminders] Sweep could not complete');
      return { ...result, error: true };
    } finally { busy = false; }
  }
  function start() {
    if (!remindersEnabled(env) || timer) return stop;
    first = setTimeout(() => { run(); }, 2 * 60 * 1000); first.unref();
    timer = setInterval(() => { run(); }, SWEEP_INTERVAL_MS); timer.unref();
    return stop;
  }
  function stop() { clearTimeout(first); clearInterval(timer); first = timer = null; }
  return { run, start, stop };
}

module.exports = { createQuickAdReminderSweeper, remindersEnabled, signupNudgeEnabled, ineligibleReason, TYPES, SWEEP_INTERVAL_MS };
