// Thin wrapper over the Paystack REST API. Amounts are always integers in kobo.
function createPaystackClient({ secretKey, fetchImpl = fetch, baseUrl = 'https://api.paystack.co' }) {
  async function post(path, body) {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok || json.status === false) {
      const err = new Error(json.message || `Paystack error ${res.status}`);
      err.httpStatus = res.status; // lets callers tell "definitely rejected" from "network failure"
      throw err;
    }
    return json.data;
  }

  return {
    initializeTransaction: ({ email, amountKobo, reference, callbackUrl }) =>
      post('/transaction/initialize', { email, amount: amountKobo, reference, callback_url: callbackUrl }),

    chargeAuthorization: ({ authorizationCode, email, amountKobo, reference }) =>
      post('/transaction/charge_authorization', {
        authorization_code: authorizationCode,
        email,
        amount: amountKobo,
        reference,
      }),
  };
}

module.exports = { createPaystackClient };
