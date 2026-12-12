// In-memory fake that mimics the unique-key and ledger behaviour of the real Prisma store.
function createFakeStore({ plans = [], subscriptions = [], payments = [] } = {}) {
  const events = new Set();
  const ledger = [];
  const customers = [];
  let idCounter = 0;
  const nextId = (prefix) => `${prefix}${++idCounter}`;
  const sub = (id) => subscriptions.find((s) => s.id === id);

  return {
    ledger, payments, subscriptions, customers,

    async recordWebhookEvent({ eventKey }) {
      if (events.has(eventKey)) return false;
      events.add(eventKey);
      return true;
    },
    async markWebhookProcessed() {},

    async findPaymentByReference(ref) {
      const p = payments.find((x) => x.reference === ref);
      return p ? { ...p, subscription: sub(p.subscriptionId) } : null;
    },
    async flagPaymentForReview(id) { payments.find((p) => p.id === id).status = 'NEEDS_REVIEW'; },
    async markPaymentPaidWithLedger({ paymentId, reference, amountKobo, subscriptionId, newPeriodEnd, authorizationCode }) {
      payments.find((p) => p.id === paymentId).status = 'PAID';
      ledger.push({ paymentId, reference, amountKobo, type: 'PAYMENT' });
      const s = sub(subscriptionId);
      s.status = 'ACTIVE';
      s.currentPeriodEnd = newPeriodEnd;
      s.retryCount = 0;
      s.nextRetryAt = null;
      if (authorizationCode) s.authorizationCode = authorizationCode;
    },
    async createPaymentIfAbsent({ subscriptionId, reference, amountKobo }) {
      if (payments.some((p) => p.reference === reference)) return null;
      const p = { id: nextId('pay'), subscriptionId, reference, amountKobo, status: 'PENDING' };
      payments.push(p);
      return p;
    },
    async markPaymentFailed(id) { payments.find((p) => p.id === id).status = 'FAILED'; },

    async findPlan(id) { return plans.find((p) => p.id === id) || null; },
    async upsertCustomer(email) {
      let c = customers.find((x) => x.email === email);
      if (!c) { c = { id: nextId('cus'), email }; customers.push(c); }
      return c;
    },
    async createSubscription({ customerId, planId }) {
      const s = {
        id: nextId('sub'), customerId, planId, status: 'PENDING', currentPeriodEnd: null,
        authorizationCode: null, retryCount: 0, nextRetryAt: null,
        plan: plans.find((p) => p.id === planId), customer: customers.find((c) => c.id === customerId),
      };
      subscriptions.push(s);
      return s;
    },
    async findDueSubscriptions(now) {
      return subscriptions.filter((s) => s.authorizationCode && (
        (s.status === 'ACTIVE' && s.currentPeriodEnd <= now) ||
        (s.status === 'PAST_DUE' && s.nextRetryAt <= now)
      ));
    },
    async markPastDue(id, { retryCount, nextRetryAt }) {
      Object.assign(sub(id), { status: 'PAST_DUE', retryCount, nextRetryAt });
    },
    async cancelSubscription(id) { Object.assign(sub(id), { status: 'CANCELED', nextRetryAt: null }); },
  };
}

module.exports = { createFakeStore };
