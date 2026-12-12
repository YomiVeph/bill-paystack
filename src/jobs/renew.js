// Run daily (system cron, a scheduler, or node-cron): node src/jobs/renew.js
const { createPrismaStore } = require('../store/prismaStore');
const { createPaystackClient } = require('../paystack/client');
const { renewDueSubscriptions } = require('../billing/service');

(async () => {
  const store = createPrismaStore();
  const paystack = createPaystackClient({ secretKey: process.env.PAYSTACK_SECRET_KEY });
  const summary = await renewDueSubscriptions({ store, paystack });
  console.log('renewal run finished', summary);
  process.exit(0);
})().catch((err) => {
  console.error('renewal run crashed', err);
  process.exit(1);
});
