---
name: mirna-money
description: Rules for changing Mirna's financial logic and stored data safely. Use when touching src/domain, src/db, src/features/export or ai-plan imports, or any code that reads, sums, formats, creates, edits or deletes money, transactions, plans, goals, debts or budgets. Not needed for pure styling.
---

# Changing money safely

## Before writing

1. Read `docs/FINANCIAL-INVARIANTS.md` and name the invariants the change touches.
2. Search `src/domain/calculations.ts`, `recurrence.ts`, `savingsTransfers.ts`, `payments.ts` and `src/lib/{dates,format}.ts` for the value you need. A second way to compute a balance, month key or parsed amount is a defect even when both agree today.
3. Write one worked example by hand: input rows, expected result, and which rule gives it. That becomes the first test.

## Rules

- Mutations go through `src/db/commands.ts`. It validates, writes, records the audit entry and queues sync in one Dexie transaction. Components never write to `db` directly.
- Compute in pure `src/domain` functions that take data and an explicit date. No `Date.now()` and no JSX in there.
- Amounts stay integers. Any division needs a stated rounding rule and parts that sum to the total.
- Dates are local `YYYY-MM-DD` strings; use `src/lib/dates.ts`. `toISOString().slice(0, 10)` returns the UTC day, which is yesterday in Belgrade just after midnight.
- Transfers are neither income nor expense. Adjustments change balances but not reports. Protected money is not spendable.
- A missing amount is not zero. Do not hide it with `?? 0`; `null` and an explicit `0` mean different things here.
- A linked record (`occurrenceKey`, `goalId`, `plannedEventId`, `debtPaymentId`, `plannedIncomeId`) belongs to a flow. Copying, editing or deleting it alone breaks the pair.
- An error either rolls everything back or reaches the user in Serbian. Never catch and report success.

## Prove it

- Watch the new test fail before the fix. A test that was never red proves little.
- Cover what usually breaks: month end (29-31), leap February, the December to January step, the minutes after local midnight, an explicit zero override, an archived account, a protected account, and two rapid submissions.
- For anything that sums or allocates, also check a property over many generated inputs: totals are conserved, order does not matter, repeating the action changes nothing.
- For writes, assert the audit entry and, on failure, that nothing at all was written.
