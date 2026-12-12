const { nextPeriodEnd } = require('../billing/periods');

function buildEventKey(event) {
  const id = event?.data?.id ?? event?.data?.reference;
  return `${event?.event}:${id}`;
}

async function processWebhook(store, rawBody, now = new Date()) {
  const event = JSON.parse(rawBody);
  const eventKey = buildEventKey(event);

  // Store the raw event first. If it already exists this is a redelivery: do nothing.
  const isNew = await store.recordWebhookEvent({ eventKey, eventType: event.event, rawBody });
  if (!isNew) return { status: 'duplicate', eventKey };

  let result;
  switch (event.event) {
    case 'charge.success':
      result = await handleChargeSuccess(store, event.data, now);
      break;
    default:
      result = { status: 'ignored' };
  }

  await store.markWebhookProcessed(eventKey);
  return { ...result, eventKey };
}

async function handleChargeSuccess(store, data, now) {
  const payment = await store.findPaymentByReference(data.reference);
  if (!payment) return { status: 'unknown_reference' };
  if (payment.status === 'PAID') return { status: 'already_paid' };

  // Never trust the gateway blindly: the amount must match what we expected to charge.
  if (data.amount !== payment.amountKobo) {
    await store.flagPaymentForReview(payment.id, `amount mismatch: expected ${payment.amountKobo}, got ${data.amount}`);
    return { status: 'amount_mismatch' };
  }

  // Paystack only lets us reuse the card for renewals when the authorization is reusable.
  const auth = data.authorization;
  const authorizationCode = auth?.reusable ? auth.authorization_code : null;

  // One atomic write in the real store: payment paid + ledger entry + subscription active.
  await store.markPaymentPaidWithLedger({
    paymentId: payment.id,
    reference: data.reference,
    amountKobo: data.amount,
    subscriptionId: payment.subscriptionId,
    newPeriodEnd: nextPeriodEnd(payment.subscription, now),
    authorizationCode,
  });
  return { status: 'paid' };
}

module.exports = { processWebhook, buildEventKey };
