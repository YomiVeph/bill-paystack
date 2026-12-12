const coded = (code, message) => Object.assign(new Error(message), { code });

// Refunds that are in flight or done all count against what can still be refunded.
const COMMITTED_STATUSES = ["PENDING", "PROCESSED", "NEEDS_REVIEW"];

function resolveRefundAmount({
  paymentAmountKobo,
  committedKobo,
  requestedKobo,
}) {
  const remaining = paymentAmountKobo - committedKobo;
  if (remaining <= 0)
    throw coded(
      "REFUND_EXCEEDS_REMAINING",
      "nothing left to refund on this payment"
    );
  const amount = requestedKobo ?? remaining; // no amount means refund whatever is left
  if (!Number.isInteger(amount) || amount <= 0)
    throw coded("INVALID_AMOUNT", "amount must be a positive integer in kobo");
  if (amount > remaining)
    throw coded(
      "REFUND_EXCEEDS_REMAINING",
      `only ${remaining} kobo can still be refunded`
    );
  return amount;
}

module.exports = { resolveRefundAmount, COMMITTED_STATUSES, coded };
