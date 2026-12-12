const DAY_MS = 24 * 60 * 60 * 1000;

const addDays = (date, days) => new Date(date.getTime() + days * DAY_MS);

// First payment: period starts now. Renewals extend from the old period end, so billing dates don't drift.
function nextPeriodEnd(subscription, now) {
  const base = subscription.currentPeriodEnd ?? now;
  return addDays(base, subscription.plan.intervalDays);
}

module.exports = { addDays, nextPeriodEnd, DAY_MS };
