import fs from 'node:fs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const source = new URL('../src/worker.js', import.meta.url);
const temporaryWorker = new URL('./.worker-bank-checkout-test.mjs', import.meta.url);
fs.copyFileSync(source, temporaryWorker);

const rows = new Map();
class Statement {
  constructor(sql) { this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() {
    assert.match(this.sql, /SELECT value_json, etag FROM kv_store/);
    const [namespace, key] = this.values;
    const row = rows.get(`${namespace}::${key}`);
    return row ? { value_json: JSON.stringify(row.value), etag: row.etag } : null;
  }
  async run() {
    if (this.sql.startsWith('INSERT OR IGNORE INTO kv_store')) {
      const [namespace, key, json, etag] = this.values;
      const compound = `${namespace}::${key}`;
      if (rows.has(compound)) return { meta: { changes: 0 } };
      rows.set(compound, { value: JSON.parse(json), etag });
      return { meta: { changes: 1 } };
    }
    if (this.sql.startsWith('UPDATE kv_store')) {
      const [namespace, key, json, etag, , expected] = this.values;
      const compound = `${namespace}::${key}`;
      const current = rows.get(compound);
      if (!current || current.etag !== String(expected)) return { meta: { changes: 0 } };
      rows.set(compound, { value: JSON.parse(json), etag });
      return { meta: { changes: 1 } };
    }
    if (this.sql.startsWith('INSERT INTO kv_store')) {
      const [namespace, key, json, etag] = this.values;
      rows.set(`${namespace}::${key}`, { value: JSON.parse(json), etag });
      return { meta: { changes: 1 } };
    }
    if (this.sql.startsWith('DELETE FROM kv_store')) {
      const [namespace, key] = this.values;
      rows.delete(`${namespace}::${key}`);
      return { meta: { changes: 1 } };
    }
    throw new Error(`Unexpected isolated-test SQL: ${this.sql}`);
  }
}
const database = { prepare(sql) { return new Statement(sql); } };
const env = {
  CHECKOUT_DB: database,
  ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
  ALLOWED_ORIGIN: 'https://vestigeltd.co.za',
  CHECKOUT_SIGNING_SECRET: 'isolated-checkout-test-secret-32-bytes-minimum',
  VESTIGE_COLLECTION_ACCESS_CODE: 'LOCAL-TEST-COLLECTION-CODE',
  // Synthetic credentials satisfy the Worker's startup guard; the fetch stub below
  // intercepts every Zoho call and never permits a real outbound request.
  ZOHO_CLIENT_ID: 'isolated-test-client',
  ZOHO_CLIENT_SECRET: 'isolated-test-secret',
  ZOHO_REFRESH_TOKEN: 'isolated-test-refresh-token',
  ZOHO_ORGANIZATION_ID: 'isolated-test-organisation'
};

const originalFetch = globalThis.fetch;
const externalRequests = [];
globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  externalRequests.push(url.toString());
  if (url.hostname === 'accounts.zoho.com' && url.pathname === '/oauth/v2/token') {
    return new Response(JSON.stringify({
      access_token: 'isolated-fake-access-token',
      api_domain: 'https://www.zohoapis.com',
      expires_in: 3600
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (url.hostname === 'www.zohoapis.com' && url.pathname.startsWith('/books/') && url.pathname.endsWith('/items')) {
    return new Response(JSON.stringify({ code: 0, items: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  }
  if (url.hostname === 'www.zohoapis.com' && url.pathname.startsWith('/books/')) {
    return new Response(JSON.stringify({ code: 1, message: 'Blocked by isolated test mock.' }), {
      status: 503,
      headers: { 'content-type': 'application/json' }
    });
  }
  throw new Error(`Blocked unexpected external request in isolated test: ${url.origin}`);
};

try {
  const { default: worker } = await import(pathToFileURL(temporaryWorker.pathname).href + `?test=${Date.now()}`);

  async function call(body) {
    const response = await worker.fetch(new Request('https://vestigeltd.co.za/api/zoho', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://vestigeltd.co.za'
      },
      body: JSON.stringify(body)
    }), env);
    return { status: response.status, body: await response.json() };
  }

  const base = {
    action: 'prepare_bank_order',
    checkoutId: 'isolated-checkout-000001',
    customerName: 'Test Customer',
    email: 'checkout-test@example.invalid',
    mobile: '+27820000000',
    addressLine1: '1 Test Street',
    addressLine2: 'Test Suburb',
    city: 'Cape Town',
    province: 'Western Cape',
    postalCode: '8000',
    country: 'South Africa',
    items: [{ productKey: 'bc10000:blueberry-mint', itemId: '123456789', quantity: 1 }],
    deliveryMethod: 'collection',
    courierLocker: '',
    amount: 300
  };

  let result = await call({ ...base, checkoutId: 'isolated-collection-no-token' });
  assert.equal(result.status, 401);
  assert.match(result.body.message, /checkout token|collection access/i);

  result = await call({
    ...base,
    checkoutId: 'isolated-courier-no-locker',
    deliveryMethod: 'courier_locker',
    courierLocker: '',
    amount: 360
  });
  assert.equal(result.status, 400);
  assert.match(result.body.message, /locker/i);

  result = await call({
    ...base,
    checkoutId: 'isolated-invalid-collection-code',
    collectionAccessToken: 'invalid.token'
  });
  assert.equal(result.status, 401);
  assert.match(result.body.message, /token|collection access/i);

  const tokenResult = await call({
    action: 'verify_collection_access',
    checkoutId: 'isolated-collection-valid-token',
    code: env.VESTIGE_COLLECTION_ACCESS_CODE
  });
  assert.equal(tokenResult.status, 200);
  assert.ok(tokenResult.body.collectionAccessToken);

  // A valid collection request must pass fulfilment/authorisation/total validation and
  // proceed to the Zoho stock preflight. The isolated environment has no Zoho credentials,
  // so it must stop there without creating an invoice or touching a real account.
  result = await call({
    ...base,
    checkoutId: 'isolated-collection-valid-token',
    collectionAccessToken: tokenResult.body.collectionAccessToken
  });
  assert.equal(result.status, 409, JSON.stringify(result.body));
  assert.match(result.body.message || '', /selected Zoho Books Item no longer exists/i);
  assert.doesNotMatch(result.body.message || '', /locker|required collection access|invalid total/i);

  const validCourier = await call({
    ...base,
    checkoutId: 'isolated-courier-valid-locker',
    deliveryMethod: 'courier_locker',
    courierLocker: 'LOCKER123',
    amount: 360
  });
  assert.equal(validCourier.status, 409, JSON.stringify(validCourier.body));
  assert.match(validCourier.body.message || '', /selected Zoho Books Item no longer exists/i);
  assert.doesNotMatch(validCourier.body.message || '', /locker|required collection access|invalid total/i);

  const wrongTotal = await call({
    ...base,
    checkoutId: 'isolated-collection-valid-token',
    collectionAccessToken: tokenResult.body.collectionAccessToken,
    amount: 359
  });
  assert.equal(wrongTotal.status, 400);
  assert.match(wrongTotal.body.message, /total/i);

  assert.ok(externalRequests.length > 0, 'valid checkout should reach the mocked Zoho stock preflight');
  assert.ok(externalRequests.every((url) => {
    const host = new URL(url).hostname;
    return host === 'accounts.zoho.com' || host === 'www.zohoapis.com';
  }), 'all external calls must be intercepted to the explicit Zoho mocks');
  console.log('PASS collection rejects missing authorisation');
  console.log('PASS courier rejects missing locker');
  console.log('PASS invalid collection token is rejected');
  console.log('PASS valid collection authorisation passes server validation');
  console.log('PASS valid collection reaches isolated stock preflight without creating a live order');
  console.log('PASS valid courier locker reaches isolated stock preflight without creating a live order');
  console.log('PASS server rejects manipulated checkout totals');
  console.log('PASS all Zoho requests were intercepted by deterministic mocks; no live integrations were used');
} finally {
  globalThis.fetch = originalFetch;
  fs.rmSync(temporaryWorker, { force: true });
}
