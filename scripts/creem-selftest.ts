// Proves the credit ledger behaviour the app relies on, against a throwaway credits account.
// Prints one PASS or FAIL line per check. Exits 1 if any check fails.
// Run: npx tsx --env-file=.env.local scripts/creem-selftest.ts

import { CREEM, balance, creemCall, debit, describeCreemError, reverse } from "../lib/creem";

const START_BALANCE = 10;
const BIG_DEBIT = 100;

let failed = 0;
function line(ok: boolean, what: string, detail: string) {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}  (${detail})`);
}

const debitMs: number[] = [];
const balanceMs: number[] = [];
async function timed<T>(bucket: number[], fn: () => Promise<T>): Promise<T> {
  const t = Date.now();
  try {
    return await fn();
  } finally {
    bucket.push(Date.now() - t);
  }
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function main() {
  const stamp = Date.now();
  const customer = `selftest_${stamp}`;
  const made = await creemCall("POST", "/v1/customer-credits/accounts", {
    customer_id: customer,
    name: "Selftest",
    unit_label: CREEM.UNIT_LABEL,
    initial_balance: String(START_BALANCE),
  });
  if (!made.ok) {
    const d = describeCreemError(made.body, made.status);
    throw new Error(`Could not create the throwaway account: ${made.status} ${d.code}: ${d.message}`);
  }
  const acct: string = made.body.id;
  const bal = () => timed(balanceMs, () => balance(acct));
  const deb = (amount: number, key: string) => timed(debitMs, () => debit(amount, key, key, acct));
  console.log(`throwaway account ${acct} for customer id ${customer}, balance ${await bal()}`);

  // 1. debit 1
  const k1 = `selftest_${stamp}_a`;
  const d1 = await deb(1, k1);
  const b1 = await bal();
  line(d1.ok && !d1.replay && b1 === START_BALANCE - 1, "debit 1", `ok=${d1.ok}, balance ${START_BALANCE} -> ${b1}`);

  // 2. the identical debit again
  const d2 = await deb(1, k1);
  const b2 = await bal();
  line(
    d2.ok && d2.replay && d1.ok && d2.transactionId === d1.transactionId && b2 === b1,
    "identical debit is a replay and the balance does not move",
    `x-idempotent-replay=${d2.ok ? d2.replay : "n/a"}, same transaction=${d1.ok && d2.ok && d1.transactionId === d2.transactionId}, balance ${b2}`,
  );

  // 3. same key, different amount
  const d3 = await deb(2, k1);
  line(!d3.ok && d3.status === 409 && d3.code === "idempotency_key_mismatch", "same key with a different amount is refused", !d3.ok ? `${d3.status} ${d3.code}` : "accepted");

  // 4. more than the balance
  const d4 = await deb(BIG_DEBIT, `selftest_${stamp}_big`);
  const b4 = await bal();
  line(!d4.ok && d4.status === 422 && d4.code === "insufficient_balance" && b4 === b1, `debit ${BIG_DEBIT} is refused`, !d4.ok ? `${d4.status} ${d4.code}, balance ${b4}` : "accepted");

  // 4b. amount 0 is refused in code, before any call
  const d0 = await debit(0, `selftest_${stamp}_zero`, `selftest_${stamp}_zero`, acct);
  line(!d0.ok && d0.status === 400, "debit 0 is refused in code", !d0.ok ? `${d0.status} ${d0.code}` : "accepted");

  // 5. reverse, twice
  if (!d1.ok) throw new Error("Cannot test reverse: the first debit failed.");
  const r1 = await reverse(d1.transactionId, acct);
  const b5 = await bal();
  const r2 = await reverse(d1.transactionId, acct);
  const b6 = await bal();
  line(b5 === START_BALANCE, "reverse returns the credit", `balance ${b4} -> ${b5}`);
  line(b6 === START_BALANCE && r1.reversalId === r2.reversalId, "reversing twice does not move the balance", `balance ${b6}, same reversal=${r1.reversalId === r2.reversalId}`);

  // 6. six parallel debits of 3 on a balance of exactly 10
  const before = await bal();
  const results = await Promise.all(
    Array.from({ length: CREEM.RACE_DEBITS }, (_, i) => deb(CREEM.RACE_DEBIT_AMOUNT, `selftest_${stamp}_race_${i + 1}`)),
  );
  const after = await bal();
  const okCount = results.filter((r) => r.ok).length;
  const refused = results.filter((r) => !r.ok && r.status === 422 && r.code === "insufficient_balance").length;
  const expectOk = Math.floor(CREEM.RACE_BALANCE / CREEM.RACE_DEBIT_AMOUNT);
  line(
    before === CREEM.RACE_BALANCE && okCount === expectOk && refused === CREEM.RACE_DEBITS - expectOk && after === CREEM.RACE_BALANCE - expectOk * CREEM.RACE_DEBIT_AMOUNT,
    `${CREEM.RACE_DEBITS} parallel debits of ${CREEM.RACE_DEBIT_AMOUNT} on a balance of ${before}`,
    `${okCount} succeeded, ${refused} got 422 insufficient_balance, final balance ${after}`,
  );

  console.log(`latency: debit median ${median(debitMs)} ms over ${debitMs.length} calls (min ${Math.min(...debitMs)}, max ${Math.max(...debitMs)}); balance median ${median(balanceMs)} ms over ${balanceMs.length} calls (min ${Math.min(...balanceMs)}, max ${Math.max(...balanceMs)})`);
  console.log(failed === 0 ? "selftest: all checks passed" : `selftest: ${failed} check(s) failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(`creem-selftest failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
