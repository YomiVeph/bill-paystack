const { handleChargeSuccess } = require("../webhooks/handler");

const HOUR_MS = 60 * 60 * 1000;
const PAID_LIKE = new Set(["PAID", "REFUNDED", "PARTIALLY_REFUNDED"]);
// A refunded transaction may no longer read 'success' at Paystack. Confirm the exact status names on a test refund.
const REVERSED_AT_GATEWAY = new Set(["reversed", "partially_reversed"]);
const GATEWAY_PAID = new Set(["success", ...REVERSED_AT_GATEWAY]);

const SEVERITY = {
  amount_mismatch: "critical",
  paid_internally_not_at_gateway: "critical",
  paid_internally_not_success_at_gateway: "critical",
  ledger_mismatch: "critical",
  refunded_at_gateway_not_internally: "high", // refund went through at Paystack but we never recorded it
  paid_at_gateway_not_internally: "high", // usually a missed webhook or an unknown-outcome renewal
  missing_internally: "high", // money at the gateway we have no record of
  stale_pending: "low", // abandoned checkout, or an unknown-outcome charge
};

// Compare our payments against Paystack for a time window.
// Both sides are padded so a payment created right at the window edge is not reported as missing.
async function reconcile({
  store,
  paystack,
  from,
  to,
  now = new Date(),
  staleAfterHours = 24,
  paddingMs = HOUR_MS,
}) {
  const start = new Date(from.getTime() - paddingMs);
  const end = new Date(to.getTime() + paddingMs);

  const [gatewayTxns, internal] = await Promise.all([
    paystack.listTransactions({
      from: start.toISOString(),
      to: end.toISOString(),
    }),
    store.findPaymentsInWindow(start, end),
  ]);

  const gatewayByRef = new Map(gatewayTxns.map((t) => [t.reference, t]));
  const internalByRef = new Map(internal.map((p) => [p.reference, p]));
  const ledgerIds = internal
    .filter((p) =>
      ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(p.status)
    )
    .map((p) => p.id);
  const [ledgerTotals, refundTotals] = await Promise.all([
    store.findLedgerTotals(ledgerIds), // net of payments and refunds
    store.findRefundTotals(ledgerIds), // processed refunds only
  ]);

  const discrepancies = [];
  const add = (type, reference, detail) =>
    discrepancies.push({ type, severity: SEVERITY[type], reference, detail });
  let matched = 0;
  let ignored = 0;

  for (const p of internal) {
    const gw = gatewayByRef.get(p.reference);

    if (!gw) {
      if (PAID_LIKE.has(p.status)) {
        add(
          "paid_internally_not_at_gateway",
          p.reference,
          `we say ${p.status} but Paystack has no such transaction`
        );
      } else if (
        p.status === "PENDING" &&
        now - p.createdAt > staleAfterHours * HOUR_MS
      ) {
        add(
          "stale_pending",
          p.reference,
          `pending for over ${staleAfterHours}h with no Paystack record`
        );
      } else {
        ignored++; // fresh pending, or failed: nothing to compare
      }
      continue;
    }

    if (gw.amount !== p.amountKobo) {
      add(
        "amount_mismatch",
        p.reference,
        `internal ${p.amountKobo} kobo vs gateway ${gw.amount} kobo`
      );
    } else if (PAID_LIKE.has(p.status) && !GATEWAY_PAID.has(gw.status)) {
      add(
        "paid_internally_not_success_at_gateway",
        p.reference,
        `we say ${p.status} but gateway says ${gw.status}`
      );
    } else if (GATEWAY_PAID.has(gw.status) && !PAID_LIKE.has(p.status)) {
      add(
        "paid_at_gateway_not_internally",
        p.reference,
        `gateway says ${gw.status} but we say ${p.status}`
      );
    } else if (p.status === "PAID" && REVERSED_AT_GATEWAY.has(gw.status)) {
      add(
        "refunded_at_gateway_not_internally",
        p.reference,
        `gateway says ${gw.status} but we still say PAID`
      );
    } else if (
      ledgerIds.includes(p.id) &&
      (ledgerTotals.get(p.id) ?? 0) !==
        p.amountKobo - (refundTotals.get(p.id) ?? 0)
    ) {
      const expected = p.amountKobo - (refundTotals.get(p.id) ?? 0);
      add(
        "ledger_mismatch",
        p.reference,
        `ledger net ${
          ledgerTotals.get(p.id) ?? 0
        } vs expected ${expected} kobo (payment minus processed refunds)`
      );
    } else {
      matched++;
    }
  }

  for (const gw of gatewayTxns) {
    if (internalByRef.has(gw.reference)) continue;
    if (GATEWAY_PAID.has(gw.status)) {
      add(
        "missing_internally",
        gw.reference,
        `Paystack succeeded for ${gw.amount} kobo but we have no payment record`
      );
    } else {
      ignored++; // abandoned or failed at the gateway and unknown to us: harmless
    }
  }

  const bySeverity = { critical: 0, high: 0, low: 0 };
  discrepancies.forEach((d) => bySeverity[d.severity]++);

  return {
    window: { from: start, to: end },
    summary: {
      internalChecked: internal.length,
      gatewayChecked: gatewayTxns.length,
      matched,
      ignored,
      discrepancies: discrepancies.length,
      bySeverity,
    },
    discrepancies,
  };
}

// Safe auto-fix for ONE discrepancy type: a payment Paystack says succeeded but we never recorded.
// We never trust our own guess: ask Paystack to verify, then apply the same rules as the webhook
// (amount check, atomic paid + ledger + subscription update). A late webhook then becomes a harmless no-op.
async function repairPaidAtGateway({
  store,
  paystack,
  reference,
  now = new Date(),
}) {
  const data = await paystack.verifyTransaction(reference);
  if (data.status !== "success")
    return { status: "not_success_at_gateway", reference };
  const result = await handleChargeSuccess(store, data, now);
  return { ...result, reference };
}

module.exports = { reconcile, repairPaidAtGateway, SEVERITY };
