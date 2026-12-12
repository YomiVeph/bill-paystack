const { createPrismaStore } = require("../store/prismaStore");
const { createPaystackClient } = require("../paystack/client");
const { reconcile, repairPaidAtGateway } = require("../billing/reconcile");

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

(async () => {
  const store = createPrismaStore();
  const paystack = createPaystackClient({
    secretKey: process.env.PAYSTACK_SECRET_KEY,
  });

  const to = arg("to") ? new Date(arg("to")) : new Date();
  const from = arg("from")
    ? new Date(arg("from"))
    : new Date(to.getTime() - 48 * 60 * 60 * 1000);
  const params = { store, paystack, from, to };

  let report = await reconcile(params);

  if (process.argv.includes("--repair")) {
    for (const d of report.discrepancies.filter(
      (x) => x.type === "paid_at_gateway_not_internally"
    )) {
      const result = await repairPaidAtGateway({
        store,
        paystack,
        reference: d.reference,
      });
      console.log("repair", d.reference, "->", result.status);
    }
    report = await reconcile(params); // re-check so the final report shows what is still wrong
  }

  console.log(
    "Window:",
    report.window.from.toISOString(),
    "->",
    report.window.to.toISOString()
  );
  console.log("Summary:", JSON.stringify(report.summary));
  if (report.discrepancies.length) console.table(report.discrepancies);

  const needsAttention =
    report.summary.bySeverity.critical + report.summary.bySeverity.high;
  process.exit(needsAttention > 0 ? 1 : 0);
})().catch((err) => {
  console.error("reconciliation crashed", err);
  process.exit(2);
});
