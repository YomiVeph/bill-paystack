const { createApp } = require('./app');
const { createPrismaStore } = require('./store/prismaStore');
const { createPaystackClient } = require('./paystack/client');

const secretKey = process.env.PAYSTACK_SECRET_KEY; // use your TEST key (sk_test_...)
const app = createApp({
  store: createPrismaStore(),
  paystack: createPaystackClient({ secretKey }),
  paystackSecret: secretKey,
  callbackUrl: process.env.CALLBACK_URL,
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`mini-billing listening on ${port}`));
