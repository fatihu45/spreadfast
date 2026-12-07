const express = require('express');
const { createHash, timingSafeEqual } = require('node:crypto');
const { remindersEnabled } = require('../services/quickAdReminders');

const digest = value => createHash('sha256').update(String(value)).digest();
function presentedSecret(req) {
  const bearer = /^Bearer (.+)$/i.exec(req.get('authorization') || '');
  return req.get('x-cron-secret') || (bearer && bearer[1]) || '';
}

// External scheduler hook. It also wakes a sleeping free-tier instance. The route does not exist
// (404) unless the feature flag is on and a secret is configured.
function createQuickAdReminderRouter({ sweeper, env = process.env }) {
  const router = express.Router();
  router.post('/run', async (req, res) => {
    const secret = env.QUICKAD_REMINDERS_CRON_SECRET;
    if (!remindersEnabled(env) || !secret) return res.status(404).json({ success: false, message: 'Not found.' });
    if (!timingSafeEqual(digest(presentedSecret(req)), digest(secret))) return res.status(401).json({ success: false, message: 'Unauthorized.' });
    const result = await sweeper.run();
    res.json({ success: true, ...result });
  });
  return router;
}
module.exports = { createQuickAdReminderRouter };
