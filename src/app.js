const express = require('express');
const { verifySignature } = require('./verifySignature');
const { processWebhook } = require('./webhooks/handler');
const { startSubscription } = require('./billing/service');

function createApp({ store, paystack, paystackSecret, callbackUrl }) {
  const app = express();

  // Webhook route uses express.raw so we keep the exact bytes Paystack signed.
  // JSON parsing is applied per-route, never globally, or it would break the signature check.
  app.post('/webhooks/paystack', express.raw({ type: 'application/json' }), async (req, res) => {
    const rawBody = req.body?.toString('utf8');
    const signature = req.get('x-paystack-signature');

    if (!verifySignature(rawBody, signature, paystackSecret)) {
      return res.status(401).json({ error: 'invalid signature' });
    }
    try {
      return res.status(200).json(await processWebhook(store, rawBody));
    } catch (err) {
      console.error('webhook processing failed', err);
      return res.status(500).json({ error: 'processing failed' }); // non-2xx makes Paystack retry
    }
  });

  app.post('/subscriptions', express.json(), async (req, res) => {
    const { email, planId } = req.body || {};
    if (typeof email !== 'string' || !email.includes('@') || typeof planId !== 'string') {
      return res.status(400).json({ error: 'email and planId are required' });
    }
    try {
      const result = await startSubscription({ store, paystack, email, planId, callbackUrl });
      return res.status(201).json(result);
    } catch (err) {
      if (err.code === 'PLAN_NOT_FOUND') return res.status(404).json({ error: 'plan not found' });
      console.error('start subscription failed', err);
      return res.status(502).json({ error: 'could not start payment' });
    }
  });

  app.get('/health', (_req, res) => res.json({ ok: true }));
  return app;
}

module.exports = { createApp };
