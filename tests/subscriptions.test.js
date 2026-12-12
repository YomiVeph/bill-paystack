const request = require('supertest');
const { createApp } = require('../src/app');
const { createFakeStore } = require('./helpers/fakeStore');

function setup() {
  const store = createFakeStore({ plans: [{ id: 'plan1', amountKobo: 500000, intervalDays: 30 }] });
  const calls = [];
  const paystack = {
    async initializeTransaction(args) {
      calls.push(args);
      return { authorization_url: 'https://checkout.paystack.com/test123', reference: args.reference };
    },
  };
  const app = createApp({ store, paystack, paystackSecret: 'sk_test_x', callbackUrl: 'http://localhost/cb' });
  return { store, calls, app };
}

describe('POST /subscriptions', () => {
  test('creates a pending subscription and payment, returns the checkout URL', async () => {
    const { app, store, calls } = setup();
    const res = await request(app).post('/subscriptions').send({ email: 'ada@example.com', planId: 'plan1' });
    expect(res.status).toBe(201);
    expect(res.body.authorizationUrl).toBe('https://checkout.paystack.com/test123');
    expect(store.subscriptions[0].status).toBe('PENDING');
    expect(store.payments[0].status).toBe('PENDING');
    expect(calls[0].amountKobo).toBe(500000);
  });

  test('ignores any amount sent by the client', async () => {
    const { app, calls } = setup();
    await request(app).post('/subscriptions').send({ email: 'ada@example.com', planId: 'plan1', amount: 1 });
    expect(calls[0].amountKobo).toBe(500000);
  });

  test('unknown plan returns 404 and creates nothing', async () => {
    const { app, store } = setup();
    const res = await request(app).post('/subscriptions').send({ email: 'ada@example.com', planId: 'nope' });
    expect(res.status).toBe(404);
    expect(store.subscriptions).toHaveLength(0);
  });

  test('missing email returns 400', async () => {
    const { app } = setup();
    const res = await request(app).post('/subscriptions').send({ planId: 'plan1' });
    expect(res.status).toBe(400);
  });
});
