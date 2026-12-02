const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const jwt = require('jsonwebtoken');
const { once } = require('node:events');
const { authenticateToken } = require('../middleware/auth');
const { isAdmin } = require('../services/adminAccess');
const { campaignView } = require('../services/campaignView');
const { safeError } = require('../services/safeError');

const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
const SECRET = 'legacy-access-test-only';
const previous = { JWT_SECRET: process.env.JWT_SECRET, ADMIN_EMAIL: process.env.ADMIN_EMAIL };

const campaign = {
  id: 'camp', companyId: 'company', title: 'Private launch', paystackReference: 'psk_private',
  subscribedPromoters: [{ promoterId: 'promoter', promoterName: 'Ada' }],
  brandAssets: [{ fileUrl: '/uploads/secret.png' }]
};
const cloudinaryUrl = 'https://res.cloudinary.com/demo/private/logo.png';
const assets = [{ _id: 'asset-1', file_name: 'logo.png', file_type: 'image', cloudinary_url: cloudinaryUrl }];
const users = {
  company: { id: 'company', email: 'company@example.test', role: 'company' },
  promoter: { id: 'promoter', email: 'promoter@example.test', role: 'promoter' },
  stranger: { id: 'stranger', email: 'stranger@example.test', role: 'promoter' },
  admin: { id: 'admin', email: 'admin@example.test', role: 'admin' }
};

test.before(() => {
  process.env.JWT_SECRET = SECRET;
  process.env.ADMIN_EMAIL = 'admin@example.test';
});
test.after(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function handlersFor(method, route, extra = {}) {
  const captured = {};
  const context = {
    app: {
      get(path, ...handlers) { captured.handlers = handlers; },
      use(path, ...handlers) { captured.handlers = handlers; }
    },
    authenticateToken, isAdmin, campaignView, safeError, console, ...extra
  };
  const needle = `app.${method}('${route}'`;
  const start = source.indexOf(needle);
  assert.notEqual(start, -1, needle);
  const end = source.indexOf('\n});', start) + 4;
  vm.createContext(context);
  vm.runInContext(source.slice(start, end), context);
  return captured.handlers;
}

async function listen(mount) {
  const app = express();
  app.locals.db = { User: { findOne: async ({ id }) => users[id] || null } };
  mount(app);
  const server = app.listen(0);
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

const token = id => jwt.sign({ id }, SECRET);

test('asset preview returns Cloudinary URLs only to the owner, a subscriber, or an admin', async t => {
  const handlers = handlersFor('get', '/api/campaigns/:campaignId/assets/preview', {
    DB: { Campaign: { findOne: async () => campaign }, CampaignAsset: { find: async () => assets } }
  });
  assert.equal(handlers[0], authenticateToken);
  const { server, base } = await listen(app => app.get('/api/campaigns/:campaignId/assets/preview', ...handlers));
  t.after(() => server.close());
  const get = authorization => fetch(`${base}/api/campaigns/camp/assets/preview`, {
    headers: authorization ? { Authorization: authorization } : {}
  });

  const anonymous = await get();
  assert.equal(anonymous.status, 401);
  assert.equal(JSON.stringify(await anonymous.json()).includes('cloudinary'), false);

  const invalid = await get('Bearer not-a-token');
  assert.equal(invalid.status, 401);

  const stranger = await get(`Bearer ${token('stranger')}`);
  assert.equal(stranger.status, 403);
  assert.equal(JSON.stringify(await stranger.json()).includes('cloudinary'), false);

  for (const id of ['company', 'promoter', 'admin']) {
    const response = await get(`Bearer ${token(id)}`);
    assert.equal(response.status, 200, id);
    assert.equal((await response.json()).assets[0].url, cloudinaryUrl);
  }

  const missingHandlers = handlersFor('get', '/api/campaigns/:campaignId/assets/preview', {
    DB: { Campaign: { findOne: async () => null }, CampaignAsset: { find: async () => assets } }
  });
  const missing = await listen(app => app.get('/api/campaigns/:campaignId/assets/preview', ...missingHandlers));
  t.after(() => missing.server.close());
  const notFound = await fetch(`${missing.base}/api/campaigns/missing/assets/preview`, {
    headers: { Authorization: `Bearer ${token('company')}` }
  });
  assert.equal(notFound.status, 404);
  assert.equal(JSON.stringify(await notFound.json()).includes('cloudinary'), false);
});

test('campaign catalog reads require a logged-in account and keep private fields filtered', async t => {
  const list = handlersFor('get', '/api/campaigns', {
    DB: { Campaign: { find: async () => [campaign], findOne: async () => campaign } }
  });
  const detail = handlersFor('get', '/api/campaigns/:campaignId', {
    DB: { Campaign: { find: async () => [campaign], findOne: async () => campaign } }
  });
  assert.equal(list[0], authenticateToken);
  assert.equal(detail[0], authenticateToken);
  const { server, base } = await listen(app => {
    app.get('/api/campaigns', ...list);
    app.get('/api/campaigns/:campaignId', ...detail);
  });
  t.after(() => server.close());

  for (const path of ['/api/campaigns', '/api/campaigns/camp']) {
    const anonymous = await fetch(base + path);
    assert.equal(anonymous.status, 401);
    assert.equal(JSON.stringify(await anonymous.json()).includes('psk_private'), false);
  }

  const response = await fetch(`${base}/api/campaigns/camp`, { headers: { Authorization: `Bearer ${token('stranger')}` } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.campaign.title, 'Private launch');
  assert.equal(body.campaign.paystackReference, undefined);
  assert.equal(body.campaign.brandAssets, undefined);
});

test('a company campaign list is limited to that company or an admin', async t => {
  const handlers = handlersFor('get', '/api/campaigns/company/:companyId', {
    DB: { Campaign: { find: async () => [campaign] } }
  });
  assert.equal(handlers[0], authenticateToken);
  const { server, base } = await listen(app => app.get('/api/campaigns/company/:companyId', ...handlers));
  t.after(() => server.close());
  const get = id => fetch(`${base}/api/campaigns/company/company`, {
    headers: id ? { Authorization: `Bearer ${token(id)}` } : {}
  });

  assert.equal((await get()).status, 401);
  const stranger = await get('stranger');
  assert.equal(stranger.status, 403);
  assert.equal(JSON.stringify(await stranger.json()).includes('psk_private'), false);

  for (const id of ['company', 'admin']) {
    const response = await get(id);
    assert.equal(response.status, 200, id);
    assert.equal((await response.json()).campaigns[0].id, 'camp');
  }
});

test('legacy upload files are not served', async t => {
  assert.equal(source.includes('express.static(uploadsDir)'), false);
  const handlers = handlersFor('use', '/uploads');
  const { server, base } = await listen(app => app.use('/uploads', ...handlers));
  t.after(() => server.close());
  const response = await fetch(`${base}/uploads/secret.png`);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).message, 'Not found');
});
