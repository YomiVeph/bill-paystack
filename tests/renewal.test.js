const { renewDueSubscriptions } = require('../src/billing/service');
const { createFakeStore } = require('./helpers/fakeStore');

const NOW = new Date('2026-12-12T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

const makeSub = (overrides = {}) => ({
  id: 's1', status: 'ACTIVE', planId: 'plan1', currentPeriodEnd: new Date('2026-12-11T00:00:00Z'),
  authorizationCode: 'AUTH_x', retryCount: 0, nextRetryAt: null,
  plan: { id: 'plan1', amountKobo: 500000, intervalDays: 30 },
  customer: { id: 'c1', email: 'ada@example.com' },
  ...overrides,
});

function fakePaystack(impl) {
  const calls = [];
  return { calls, async chargeAuthorization(args) { calls.push(args); return impl(args); } };
}

describe('renewDueSubscriptions', () => {
  test('charges a due subscription once, but leaves "paid" to the webhook', async () => {
    const sub = makeSub();
    const store = createFakeStore({ subscriptions: [sub] });
    const paystack = fakePaystack(() => ({ status: 'success' }));

    const summary = await renewDueSubscriptions({ store, paystack, now: NOW });

    expect(summary.charged).toBe(1);
    expect(paystack.calls).toHaveLength(1);
    expect(paystack.calls[0]).toMatchObject({
      reference: 'renew_s1_2026-12-11_try0', amountKobo: 500000, authorizationCode: 'AUTH_x',
    });
    expect(store.payments[0].status).toBe('PENDING');
    expect(sub.status).toBe('ACTIVE');
  });

  test('running the job twice never charges the same attempt twice', async () => {
    const store = createFakeStore({ subscriptions: [makeSub()] });
    const paystack = fakePaystack(() => ({ status: 'success' }));

    await renewDueSubscriptions({ store, paystack, now: NOW });
    const second = await renewDueSubscriptions({ store, paystack, now: NOW });

    expect(paystack.calls).toHaveLength(1);
    expect(second.skipped).toBe(1);
  });

  test('ignores subscriptions that are not due or have no saved authorization', async () => {
    const notDue = makeSub({ id: 's2', currentPeriodEnd: new Date(NOW.getTime() + 5 * DAY) });
    const noAuth = makeSub({ id: 's3', authorizationCode: null });
    const store = createFakeStore({ subscriptions: [notDue, noAuth] });
    const paystack = fakePaystack(() => ({ status: 'success' }));

    await renewDueSubscriptions({ store, paystack, now: NOW });
    expect(paystack.calls).toHaveLength(0);
  });

  test('a declined charge marks the payment FAILED and the subscription PAST_DUE with a 1-day retry', async () => {
    const sub = makeSub();
    const store = createFakeStore({ subscriptions: [sub] });
    const paystack = fakePaystack(() => ({ status: 'failed' }));

    const summary = await renewDueSubscriptions({ store, paystack, now: NOW });

    expect(summary.failed).toBe(1);
    expect(store.payments[0].status).toBe('FAILED');
    expect(sub.status).toBe('PAST_DUE');
    expect(sub.retryCount).toBe(1);
    expect(sub.nextRetryAt).toEqual(new Date(NOW.getTime() + 1 * DAY));
  });

  test('a retry uses a new reference so it is a distinct, traceable attempt', async () => {
    const sub = makeSub({ status: 'PAST_DUE', retryCount: 1, nextRetryAt: new Date(NOW.getTime() - DAY) });
    const store = createFakeStore({ subscriptions: [sub] });
    const paystack = fakePaystack(() => ({ status: 'success' }));

    await renewDueSubscriptions({ store, paystack, now: NOW });
    expect(paystack.calls[0].reference).toBe('renew_s1_2026-12-11_try1');
  });

  test('after the final retry fails, the subscription is canceled', async () => {
    const sub = makeSub({ status: 'PAST_DUE', retryCount: 3, nextRetryAt: new Date(NOW.getTime() - DAY) });
    const store = createFakeStore({ subscriptions: [sub] });
    const paystack = fakePaystack(() => ({ status: 'failed' }));

    const summary = await renewDueSubscriptions({ store, paystack, now: NOW });
    expect(summary.canceled).toBe(1);
    expect(sub.status).toBe('CANCELED');
  });

  test('a network error leaves the payment PENDING for reconciliation and does not penalize the customer', async () => {
    const sub = makeSub();
    const store = createFakeStore({ subscriptions: [sub] });
    const paystack = fakePaystack(() => { throw new Error('ECONNRESET'); });

    const summary = await renewDueSubscriptions({ store, paystack, now: NOW });
    expect(summary.unknown).toBe(1);
    expect(store.payments[0].status).toBe('PENDING');
    expect(sub.status).toBe('ACTIVE');
    expect(sub.retryCount).toBe(0);
  });

  test('an explicit 4xx rejection from Paystack counts as a failed payment', async () => {
    const sub = makeSub();
    const store = createFakeStore({ subscriptions: [sub] });
    const paystack = fakePaystack(() => { const e = new Error('Invalid authorization'); e.httpStatus = 400; throw e; });

    await renewDueSubscriptions({ store, paystack, now: NOW });
    expect(sub.status).toBe('PAST_DUE');
  });
});
