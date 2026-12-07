# Quick Ad preview reminder emails

Founder-voice emails to people who made a free Quick Ad preview and never bought credits. **Off by default.** Merging this code changes nothing in production until `QUICKAD_REMINDERS_ENABLED=true` is set on the server.

## What is sent

| Key stored on the user | Email kind | Who | When |
| --- | --- | --- | --- |
| `quickAdReminders.preview1h` | `quick_preview_reminder_1h` | Completed a free-preview Quick Ad, no purchase | 1 to 12 hours after the preview completed |
| `quickAdReminders.preview24h` | `quick_preview_reminder_24h` | Same | 24 to 72 hours after the preview completed |
| `quickAdReminders.signupDay2` | `quick_signup_nudge_48h` | Signed up, never started any generation, no free preview used | 48 to 96 hours after signup. Needs `QUICKAD_SIGNUP_NUDGE_ENABLED=true` as well |

The upper bound of each window stops a first-time enable, a long outage, or a sleeping instance from emailing people about something weeks old. Anyone outside every window is simply never emailed.

Skipped: any account with a successful payment (Quick Ads credits or legacy campaign), any account holding credits, suspended/banned accounts, admins, accounts without a Quick Ads role, and accounts with `marketingOptedOut === true` (set when someone turns marketing mail off in Email preferences). A checkout started in the last 2 hours defers the reminder rather than interrupting payment.

## How it works

- Reuses the existing mail pipeline: `renderEmail` templates, the `EmailNotification` outbox, the 15-second `startEmailWorker`, the shared Resend sender and its idempotency keys. No new provider code.
- Idempotency: in one Mongo transaction the sweep re-checks eligibility, sets the user's marker with `$exists:false` as part of the filter, and writes the outbox row. The outbox id is `sha256(kind:userId)`, so a second sweep, a second instance or an external cron cannot create a second message. Removing a marker is the only way to resend.
- Replies go to `QUICKAD_REMINDER_REPLY_TO` (default `tryspreadfast@gmail.com`) through a Reply-To header, because the sender address is no-reply.
- The sweep does nothing when mail is disabled for the environment (`EMAILS_ENABLED`, or no `EMAIL_TEST_RECIPIENT` outside production), so markers are not used up on suppressed mail.

## Scheduling

1. In-process: with the flag on, the server runs a sweep 2 minutes after boot and then every 15 minutes (`setInterval`, unref'd), at most `QUICKAD_REMINDERS_BATCH_LIMIT` emails per sweep (default 20), one sweep at a time per process.
2. External: `POST /api/internal/quick-ad-reminders/run` with header `x-cron-secret: <QUICKAD_REMINDERS_CRON_SECRET>` (or `Authorization: Bearer <secret>`). The route returns 404 unless the flag is on **and** the secret is set, and 401 on a wrong secret. A request also wakes a sleeping free-tier instance.

Tradeoff: the in-process timer needs no extra service but does not run while a free Render instance is asleep, so reminders arrive late (the windows above absorb that). An external cron every 10 to 15 minutes keeps the instance awake and the timing accurate, at the cost of one more thing to run. Both can be enabled together safely.

## Turning it on (Render environment)

- `QUICKAD_REMINDERS_ENABLED=true`
- Optional: `QUICKAD_SIGNUP_NUDGE_ENABLED=true`, `QUICKAD_REMINDERS_CRON_SECRET=<long random string>`, `QUICKAD_REMINDER_REPLY_TO`, `QUICKAD_REMINDERS_BATCH_LIMIT`
- Existing settings that must already be right: `RESEND_API_KEY`, `NODE_ENV=production`, and `EMAILS_ENABLED` not `false`.

To turn it off, remove the flag or set it to anything but `true`.

## Limits and follow-ups

- No one-click unsubscribe link or `List-Unsubscribe` header: Resend's unsubscribe link only works in Broadcasts, not single sends. The footer links to the existing Email preferences page (login required) and tells people to reply. A signed unsubscribe route is a follow-up.
- Marketing consent (`marketingSubscribed`) is not required, only opt-out is honored. These are one-to-one lifecycle emails about an action the person just took.
- The generation lookup scans completed free previews inside the window, up to 10x the batch limit per sweep, with no new index. Fine at current volume; add an index on `freePreview, completedAt` if the collection grows large.
- Backend CI `npm audit` fails on mongoose 9.12.1 independently of this change.
