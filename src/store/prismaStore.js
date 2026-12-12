const { PrismaClient, Prisma } = require('@prisma/client');

const isUniqueViolation = (err) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

function createPrismaStore(prisma = new PrismaClient()) {
  return {
    // --- webhooks ---
    async recordWebhookEvent({ eventKey, eventType, rawBody }) {
      try {
        await prisma.webhookEvent.create({ data: { eventKey, eventType, rawBody } });
        return true;
      } catch (err) {
        if (isUniqueViolation(err)) return false;
        throw err;
      }
    },
    markWebhookProcessed: (eventKey) =>
      prisma.webhookEvent.update({ where: { eventKey }, data: { processedAt: new Date() } }),

    // --- payments ---
    findPaymentByReference: (reference) =>
      prisma.payment.findUnique({
        where: { reference },
        include: { subscription: { include: { plan: true } } },
      }),

    flagPaymentForReview: (paymentId, reason) =>
      prisma.$transaction([
        prisma.payment.update({ where: { id: paymentId }, data: { status: 'NEEDS_REVIEW' } }),
        prisma.ledgerEntry.create({
          data: { paymentId, type: 'ADJUSTMENT', amountKobo: 0, reference: paymentId, reason },
        }),
      ]),

    markPaymentPaidWithLedger: ({ paymentId, reference, amountKobo, subscriptionId, newPeriodEnd, authorizationCode }) =>
      prisma.$transaction([
        prisma.payment.update({ where: { id: paymentId }, data: { status: 'PAID', paidAt: new Date() } }),
        prisma.ledgerEntry.create({ data: { paymentId, type: 'PAYMENT', amountKobo, reference } }),
        prisma.subscription.update({
          where: { id: subscriptionId },
          data: {
            status: 'ACTIVE',
            currentPeriodEnd: newPeriodEnd,
            retryCount: 0,
            nextRetryAt: null,
            ...(authorizationCode ? { authorizationCode } : {}),
          },
        }),
      ]),

    // Returns the new Payment, or null if this reference already exists (idempotent).
    async createPaymentIfAbsent({ subscriptionId, reference, amountKobo }) {
      try {
        return await prisma.payment.create({ data: { subscriptionId, reference, amountKobo } });
      } catch (err) {
        if (isUniqueViolation(err)) return null;
        throw err;
      }
    },

    markPaymentFailed: (paymentId) =>
      prisma.payment.update({ where: { id: paymentId }, data: { status: 'FAILED' } }),

    // --- plans, customers, subscriptions ---
    findPlan: (id) => prisma.plan.findUnique({ where: { id } }),
    upsertCustomer: (email) =>
      prisma.customer.upsert({ where: { email }, update: {}, create: { email } }),
    createSubscription: ({ customerId, planId }) =>
      prisma.subscription.create({ data: { customerId, planId } }),

    findDueSubscriptions: (now) =>
      prisma.subscription.findMany({
        where: {
          authorizationCode: { not: null },
          OR: [
            { status: 'ACTIVE', currentPeriodEnd: { lte: now } },
            { status: 'PAST_DUE', nextRetryAt: { lte: now } },
          ],
        },
        include: { plan: true, customer: true },
      }),

    markPastDue: (id, { retryCount, nextRetryAt }) =>
      prisma.subscription.update({ where: { id }, data: { status: 'PAST_DUE', retryCount, nextRetryAt } }),
    cancelSubscription: (id) =>
      prisma.subscription.update({ where: { id }, data: { status: 'CANCELED', nextRetryAt: null } }),
  };
}

module.exports = { createPrismaStore };
