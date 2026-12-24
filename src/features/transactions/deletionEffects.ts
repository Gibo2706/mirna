import { calculateDebtProgress } from '@/domain/calculations';
import { isGoalCompletionEvent } from '@/domain/goals';
import { commitmentFundingKey } from '@/domain/payments';
import { findSettledCommitment, findSettledIncome } from '@/domain/recurrence';
import type { FinanceSnapshot, LedgerTransaction } from '@/domain/types';
import { formatRsd } from '@/lib/format';

/** The transfer that was recorded together with this payment and is deleted with it. */
const findFunding = (
  { transactions }: FinanceSnapshot,
  { source, occurrenceKey, plannedEventId }: LedgerTransaction,
): LedgerTransaction | undefined => {
  const key =
    source === 'commitment' && occurrenceKey
      ? commitmentFundingKey(occurrenceKey)
      : plannedEventId && `event-funding:${plannedEventId}`;
  return key ? transactions.find((item) => item.occurrenceKey === key) : undefined;
};

/** What deleting this transaction changes besides itself, in words for the confirmation. */
export const describeDeletionEffects = (
  snapshot: FinanceSnapshot,
  transaction: LedgerTransaction,
): string[] => {
  const effects: string[] = [];
  const funding = findFunding(snapshot, transaction);
  const { occurrenceKey } = transaction;
  const remaining = snapshot.transactions.filter(({ id }) => id !== transaction.id);
  const accountName = (id: string) => snapshot.accounts.find((item) => item.id === id)?.name ?? '';

  if (transaction.source === 'commitment' && occurrenceKey) {
    const commitment = snapshot.commitments.find(
      ({ id }) => id === occurrenceKey.slice(0, occurrenceKey.lastIndexOf(':')),
    );
    if (commitment) {
      const left = findSettledCommitment(commitment, occurrenceKey, remaining);
      effects.push(
        !left
          ? `Obaveza „${commitment.name}” više nema ovaj termin u planu, pa ga neće ponovo tražiti.`
          : left.paidTransactionId
            ? `Obaveza „${commitment.name}” ostaje plaćena jer za isti termin postoji još jedno plaćanje.`
            : `Obaveza „${commitment.name}” ponovo će biti neplaćena.`,
      );
    }
    if (funding) {
      effects.push(
        `Briše se i prenos iz štednje: ${formatRsd(funding.amount)} vraća se na račun „${accountName(funding.accountId)}”.`,
      );
    }
  }

  if (transaction.plannedIncomeId && occurrenceKey) {
    const income = snapshot.plannedIncomes.find(({ id }) => id === transaction.plannedIncomeId);
    if (income) {
      const left = findSettledIncome(income, occurrenceKey, remaining);
      effects.push(
        !left
          ? `Prihod „${income.name}” više nema ovaj termin u planu, pa ga neće ponovo očekivati.`
          : left.receivedTransactionId
            ? `Prihod „${income.name}” ostaje primljen jer za isti termin postoji još jedna uplata.`
            : `Prihod „${income.name}” ponovo će biti označen kao neprimljen.`,
      );
    }
  }

  const event = snapshot.plannedEvents.find((item) => item.paidTransactionId === transaction.id);
  if (event) {
    effects.push(`Događaj „${event.title}” ponovo će biti neplaćen.`);
    const goal = snapshot.goals.find(({ id }) => id === event.linkedGoalId);
    const usedElsewhere = snapshot.plannedEvents.some(
      (item) =>
        goal && item.id !== event.id && item.paidTransactionId && isGoalCompletionEvent(goal, item),
    );
    if (goal?.usedAt && isGoalCompletionEvent(goal, event) && !usedElsewhere) {
      effects.push(`Cilj „${goal.name}” više neće biti označen kao iskorišćen.`);
    }
    if (funding) {
      effects.push(
        `Briše se i dopuna: ${formatRsd(funding.amount)} vraća se na račun „${accountName(funding.accountId)}”.`,
      );
    }
  }

  const payment = snapshot.debtPayments.find((item) => item.transactionId === transaction.id);
  const debt = snapshot.debts.find(({ id }) => id === payment?.debtId);
  if (payment && debt) {
    const progress = calculateDebtProgress(
      debt,
      snapshot.debtPayments.filter((item) => item.debtId === debt.id && item.id !== payment.id),
    );
    effects.push(
      `Dug prema „${debt.creditor}” ponovo će iznositi ${formatRsd(progress.remaining)}.`,
    );
  }

  if (transaction.goalId) {
    const goal = snapshot.goals.find(({ id }) => id === transaction.goalId);
    if (goal) effects.push(`Uplata se više neće računati u cilj „${goal.name}”.`);
  }
  return effects;
};

/** A transaction cannot return to an archived account or category, so its deletion is final. */
export const findArchivedOwner = (
  snapshot: FinanceSnapshot,
  transaction: LedgerTransaction,
): string | undefined => {
  const funding = findFunding(snapshot, transaction);
  const accountIds = [transaction, funding].flatMap((item) => [item?.accountId, item?.toAccountId]);
  const account = snapshot.accounts.find(({ id, archived }) => archived && accountIds.includes(id));
  if (account) return `Račun „${account.name}” je arhiviran`;
  const category = snapshot.categories.find(
    ({ id, archived }) => archived && id === transaction.categoryId,
  );
  return category && `Kategorija „${category.name}” je arhivirana`;
};
