const { renderLayout } = require('./emailLayout');
const SENDER = 'SpreadFast <noreply@tryspreadfast.com>';
const naira = value => new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', minimumFractionDigits: 2 }).format(value);
const date = value => new Date(value).toLocaleString('en-NG', { timeZone: 'Africa/Lagos', dateStyle: 'medium', timeStyle: 'short' }) + ' WAT';
function siteUrl(path, env = process.env) {
  for (const base of [env.FRONTEND_URL, env.CLIENT_URL, 'https://tryspreadfast.com'].filter(Boolean)) {
    try {
      const url = new URL(path, base);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
    } catch { /* A bad email URL must not prevent a financial transaction from committing. */ }
  }
}
function emailEnabled(env = process.env) {
  return env.EMAILS_ENABLED === 'true' || (env.EMAILS_ENABLED !== 'false' && env.NODE_ENV === 'production');
}

// All existing and new mail uses the same Resend client and sender.
function createEmailSender({ resend, env = process.env, logger = console, timeoutMs = 30000 }) {
  return async (to, subject, html, text, options = {}) => {
    if (!emailEnabled(env)) return { success: false, skipped: true };
    // Non-production sends must be redirected to an explicitly configured test inbox.
    if (env.NODE_ENV !== 'production' && !env.EMAIL_TEST_RECIPIENT) return { success: false, skipped: true };
    if (!resend) return { success: false, code: 'EMAIL_NOT_CONFIGURED' };
    let timer;
    // replyTo is part of the message; everything else in options is request metadata (idempotency key).
    const { replyTo, ...requestOptions } = options;
    try {
      const result = await Promise.race([resend.emails.send({ from: SENDER,
        to: env.NODE_ENV === 'production' ? to : env.EMAIL_TEST_RECIPIENT, subject, html, ...(text ? { text } : {}), ...(replyTo ? { replyTo } : {}) }, requestOptions), new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Email timeout')), timeoutMs); })]);
      if (result.error || !result.data?.id) {
        logger.error('[Email] Provider rejected message');
        return { success: false, code: 'EMAIL_PROVIDER_REJECTED' };
      }
      return { success: true, id: result.data.id };
    } catch {
      logger.error('[Email] Delivery request failed');
      return { success: false, code: 'EMAIL_REQUEST_FAILED' };
    } finally { clearTimeout(timer); }
  };
}

const firstName = name => String(name || '').trim().split(/\s+/)[0] || 'there';
// Replies to founder-voice reminders go to a real inbox, not the no-reply sender.
function reminderReplyTo(env = process.env) {
  const configured = String(env.QUICKAD_REMINDER_REPLY_TO || '').trim();
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(configured) ? configured : 'tryspreadfast@gmail.com';
}
const REMINDER_KINDS = ['quick_preview_reminder_1h', 'quick_preview_reminder_24h', 'quick_signup_nudge_48h'];
// Founder-voice lifecycle mail: no amounts, no account figures, and no promises beyond the product.
function renderReminder(kind, d, env) {
  const name = firstName(d.name);
  const copy = {
    quick_preview_reminder_1h: {
      subject: 'Your SpreadFast ad preview is waiting',
      paragraphs: [
        "I'm Fatihu, the founder of SpreadFast. I saw that you just made your first Quick Ad, and your preview is waiting for you in your account.",
        'The preview carries a SpreadFast watermark. When you add credits, the watermark is removed and you can download the finished ad. There is no subscription. You only buy credits when you need them.',
        "If anything about the preview isn't right, just reply to this email and I'll help you personally."],
      cta: 'Remove the watermark', path: '/quickads/credits'
    },
    quick_preview_reminder_24h: {
      subject: 'Your SpreadFast preview is still waiting',
      paragraphs: [
        "It's Fatihu from SpreadFast again. The Quick Ad preview you made yesterday is still waiting in your account.",
        'Adding credits removes the watermark, so you can download the finished video and post it on Instagram, WhatsApp or TikTok.',
        "If the result, the price or the payment step put you off, reply and tell me. I read every reply, and I'm happy to help you get a better ad from your photo."],
      cta: 'Get my ad without the watermark', path: '/quickads/credits'
    },
    quick_signup_nudge_48h: {
      subject: 'Make your first SpreadFast ad',
      paragraphs: [
        "I'm Fatihu, the founder of SpreadFast. You signed up a couple of days ago but haven't made an ad yet.",
        'Your first Quick Ad preview is free. Upload one clear photo of your product, pick a style, and SpreadFast turns it into a short video ad you can use on Instagram, WhatsApp or TikTok.',
        "Not sure which photo to use, or something isn't working? Reply to this email and I'll help you personally."],
      cta: 'Make my free preview', path: d.role === 'promoter' ? '/promoter/quick-ads' : '/company/quick-ads'
    }
  }[kind];
  const url = siteUrl(copy.path, env);
  const { html, text } = renderLayout({ title: copy.subject, greeting: `Hi ${name},`, paragraphs: copy.paragraphs, cta: copy.cta, url,
    signoff: 'Fatihu\nFounder, SpreadFast',
    footerNote: "You're getting this because you have a SpreadFast account. Reply to this email if you'd like these reminders to stop, or manage your",
    footerLink: { text: 'email preferences.', url: siteUrl('/email-preferences', env) } });
  return { subject: copy.subject, html, text, replyTo: reminderReplyTo(env) };
}

function renderEmail(kind, data, env = process.env) {
  const d = data;
  if (REMINDER_KINDS.includes(kind)) return renderReminder(kind, d, env);
  let subject, message, details = [], cta = 'Open SpreadFast', path = '/';
  switch (kind) {
    case 'quick_purchase':
    case 'admin_quick_purchase':
      subject = kind === 'quick_purchase' ? 'Your SpreadFast Quick Ads credits are ready' : 'New Quick Ads credit purchase';
      message = kind === 'quick_purchase' ? 'Your Quick Ads credit purchase was successful. Your credits are ready to use.' : 'A verified Quick Ads purchase has been credited to this account.';
      details = [['Customer', d.name], ['Email', d.email], ['Account type', d.role], ['Payment', naira(d.amount)], ['Credits added', d.credits], ['Available credits', d.balance], ['Reference', d.reference], ['Purchase date', date(d.date)]];
      cta = kind === 'quick_purchase' ? 'Create a Quick Ad' : 'View Quick Ads payments';
      path = kind === 'quick_purchase' ? (d.role === 'promoter' ? '/promoter/quick-ads' : '/company/quick-ads') : '/admin-portal';
      break;
    case 'withdrawal_requested':
    case 'admin_withdrawal_requested':
      subject = kind === 'withdrawal_requested' ? 'Your withdrawal request has been received' : 'New promoter withdrawal request';
      message = 'The withdrawal request is pending admin processing. We will notify you when the payment has been processed.';
      details = [['Promoter', d.name], ['Email', d.email], ['Amount requested', naira(d.amount)], ['Withdrawal ID', d.reference], ['Status', 'Pending'], ['Submitted', date(d.date)]];
      if (kind === 'admin_withdrawal_requested' && Number.isFinite(d.balance)) details.push(['Available wallet balance', naira(d.balance)]);
      cta = 'View withdrawal'; path = kind === 'withdrawal_requested' ? '/wallet' : '/admin-portal';
      break;
    case 'withdrawal_paid':
      subject = 'Your SpreadFast withdrawal has been paid';
      message = 'Your withdrawal has been processed. Please check the bank account connected to your withdrawal request.';
      details = [['Amount', naira(d.amount)], ['Withdrawal ID', d.reference], ['Status', 'Paid'], ['Processed', date(d.date)]];
      cta = 'View wallet'; path = '/wallet'; break;
    case 'quick_payment_failed':
      subject = "Your Quick Ads payment wasn't completed";
      message = 'Paystack confirmed that this payment failed. No Quick Ads credits were added or deducted for this attempt. If your bank shows a debit, contact support with the reference.';
      details = [['Attempted payment', naira(d.amount)], ['Reference', d.reference]];
      cta = 'Try again'; path = '/quickads/credits'; break;
    case 'quick_low':
    case 'quick_zero':
      subject = kind === 'quick_low' ? "You're running low on Quick Ads credits" : "You've used your Quick Ads credits";
      message = 'Your latest Quick Ad was generated successfully. Purchase credits whenever you are ready to create more.';
      details = [['Available credits', d.balance]]; cta = 'Buy Credits'; path = '/quickads/credits'; break;
    case 'password_changed':
      subject = 'Your SpreadFast password was changed';
      message = 'Your password was changed successfully. If you did not make this change, contact SpreadFast support immediately.';
      details = [['Changed', date(d.date)]]; cta = 'Open SpreadFast'; path = '/'; break;
    default: throw new Error('Unknown transactional email');
  }
  const url = siteUrl(path, env);
  const greeting = kind.startsWith('admin_') ? 'Hello SpreadFast team,' : `Hi ${d.name || 'there'},`;
  const { html, text } = renderLayout({ title: subject, greeting, paragraphs: [message], details, cta, url });
  return { subject, html, text };
}
module.exports = { createEmailSender, renderEmail, emailEnabled, REMINDER_KINDS };

