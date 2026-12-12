const crypto = require('crypto');
const request = require('supertest');
const { createApp } = require('../src/app');
const { processWebhook } = require('../src/webhooks/handler');
const { createFakeStore } = require('./helpers/fakeStore');

const SECRET = 'sk_test_dummy_secret';
const NOW = new Date('2026-12-12T00:00:00Z');

const sign = (body) => crypto.createHmac('sha512', SECRET).update(body).digest('hex');
const chargeSuccess = (overrides = {}) =>
  JSON.stringify({
    event: 'charge.success',
    data: {
      id: 1001, reference: 'ref_1', amount: 500000,
      authorization: { authorization_code: 'AUTH_abc', reusable: true },
      ...overrides,
    },
  });

function setup() {
  const plan = { id: 'plan1', amountKobo: 500000, intervalDays: 30 };
  const subscription = {
    id: 's1', status: 'PENDING', currentPeriodEnd: null, authorizationCode: null,
    retryCount: 0, nextRetryAt: null, plan,
  };
  const store = createFakeStore({
    plans: [plan], subscriptions: [subscription],
    payments: [{ id: 'p1', subscriptionId: 's1', reference: 'ref_1', amountKobo: 500000, status: 'PENDING' }],
  });
  return { store, subscription, app: createApp({ store, paystackSecret: SECRET }) };
}

const post = (app, body, signature) =>
  request(app).post('/webhooks/paystack').set('Content-Type', 'application/json')
    .set('x-paystack-signature', signature).send(body);

describe('Paystack webhook (HTTP)', () => {
  test('rejects an invalid signature and changes nothing', async () => {
    const { app, store } = setup();
    const res = await post(app, chargeSuccess(), 'bad-signature');
    expect(res.status).toBe(401);
    expect(store.payments[0].status).toBe('PENDING');
    expect(store.ledger).toHaveLength(0);
  });

  test('marks the payment paid and writes one ledger entry', async () => {
    const { app, store } = setup();
    const body = chargeSuccess();
    const res = await post(app, body, sign(body));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('paid');
    expect(store.payments[0].status).toBe('PAID');
    expect(store.ledger).toHaveLength(1);
  });

  test('a duplicate delivery is ignored (idempotent)', async () => {
    const { app, store } = setup();
    const body = chargeSuccess();
    await post(app, body, sign(body));
    const second = await post(app, body, sign(body));
    expect(second.body.status).toBe('duplicate');
    expect(store.ledger).toHaveLength(1);
  });

  test('an amount mismatch is flagged for review, not marked paid', async () => {
    const { app, store } = setup();
    const body = chargeSuccess({ amount: 100 });
    const res = await post(app, body, sign(body));
    expect(res.body.status).toBe('amount_mismatch');
    expect(store.payments[0].status).toBe('NEEDS_REVIEW');
    expect(store.ledger).toHaveLength(0);
  });
});

describe('charge.success effects on the subscription', () => {
  test('first payment activates the subscription, sets the period, saves a reusable authorization', async () => {
    const { store, subscription } = setup();
    await processWebhook(store, chargeSuccess(), NOW);
    expect(subscription.status).toBe('ACTIVE');
    expect(subscription.currentPeriodEnd).toEqual(new Date('2027-01-11T00:00:00Z')); // now + 30 days
    expect(subscription.authorizationCode).toBe('AUTH_abc');
  });

  test('a non-reusable authorization is not saved', async () => {
    const { store, subscription } = setup();
    const body = chargeSuccess({ authorization: { authorization_code: 'AUTH_x', reusable: false } });
    await processWebhook(store, body, NOW);
    expect(subscription.authorizationCode).toBeNull();
  });

  test('a successful renewal extends from the old period end and clears retry state', async () => {
    const { store, subscription } = setup();
    Object.assign(subscription, {
      status: 'PAST_DUE', currentPeriodEnd: new Date('2026-12-10T00:00:00Z'),
      retryCount: 2, nextRetryAt: new Date('2026-12-13T00:00:00Z'), authorizationCode: 'AUTH_abc',
    });
    await processWebhook(store, chargeSuccess(), NOW);
    expect(subscription.status).toBe('ACTIVE');
    expect(subscription.currentPeriodEnd).toEqual(new Date('2027-01-09T00:00:00Z')); // old end + 30 days
    expect(subscription.retryCount).toBe(0);
    expect(subscription.nextRetryAt).toBeNull();
  });
});
