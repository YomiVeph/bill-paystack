const { addDays } = require('./periods');

// Failed renewals are retried after 1, 3 and 7 days, then the subscription is canceled.
const RETRY_DELAYS_DAYS = [1, 3, 7];

async function startSubscription({ store, paystack, email, planId, callbackUrl }) {
  // The amount comes from OUR plan table, never from the client request.
  const plan = await store.findPlan(planId);
  if (!plan) {
    const err = new Error('plan not found');
    err.code = 'PLAN_NOT_FOUND';
    throw err;
  }

  const customer = await store.upsertCustomer(email);
  const subscription = await store.createSubscription({ customerId: customer.id, planId: plan.id });
  const reference = `sub_${subscription.id}_initial`;

  await store.createPaymentIfAbsent({
    subscriptionId: subscription.id,
    reference,
    amountKobo: plan.amountKobo,
  });

  const init = await paystack.initializeTransaction({
    email,
    amountKobo: plan.amountKobo,
    reference,
    callbackUrl,
  });

  return { subscriptionId: subscription.id, reference, authorizationUrl: init.authorization_url };
}

async function renewDueSubscriptions({ store, paystack, now = new Date() }) {
  const due = await store.findDueSubscriptions(now);
  const summary = { charged: 0, skipped: 0, failed: 0, canceled: 0, unknown: 0 };

  for (const sub of due) {
    const period = sub.currentPeriodEnd.toISOString().slice(0, 10);
    // Same subscription + period + attempt number always gives the same reference,
    // so running the job twice can never create a second charge for the same attempt.
    const reference = `renew_${sub.id}_${period}_try${sub.retryCount}`;

    const payment = await store.createPaymentIfAbsent({
      subscriptionId: sub.id,
      reference,
      amountKobo: sub.plan.amountKobo,
    });
    if (!payment) {
      summary.skipped++; // already attempted
      continue;
    }

    try {
      const result = await paystack.chargeAuthorization({
        authorizationCode: sub.authorizationCode,
        email: sub.customer.email,
        amountKobo: sub.plan.amountKobo,
        reference,
      });

      if (result.status === 'success') {
        // Do NOT mark paid here. The verified webhook is the source of truth.
        summary.charged++;
      } else {
        await recordFailure(store, sub, payment, now, summary);
      }
    } catch (err) {
      if (err.httpStatus >= 400 && err.httpStatus < 500) {
        await recordFailure(store, sub, payment, now, summary); // definitely rejected
      } else {
        // Network error or 5xx: outcome unknown. Leave the payment PENDING for reconciliation.
        summary.unknown++;
      }
    }
  }
  return summary;
}

async function recordFailure(store, sub, payment, now, summary) {
  await store.markPaymentFailed(payment.id);
  const retryCount = sub.retryCount + 1;

  if (retryCount > RETRY_DELAYS_DAYS.length) {
    await store.cancelSubscription(sub.id);
    summary.canceled++;
  } else {
    await store.markPastDue(sub.id, {
      retryCount,
      nextRetryAt: addDays(now, RETRY_DELAYS_DAYS[retryCount - 1]),
    });
    summary.failed++;
  }
}

module.exports = { startSubscription, renewDueSubscriptions, RETRY_DELAYS_DAYS };
