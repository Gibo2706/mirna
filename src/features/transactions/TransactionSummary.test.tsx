import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { tx } from '@/tests/factories';
import { TransactionSummary } from './TransactionSummary';

describe('TransactionSummary', () => {
  it.each([
    ['adjustment', -9260, '-9.260 RSD'],
    ['adjustment', 2000, '+2.000 RSD'],
    ['expense', 240, '−240 RSD'],
    ['income', 330, '+330 RSD'],
    ['transfer', 10000, '10.000 RSD'],
  ] as const)('shows %s of %i with its correct sign', (type, amount, expected) => {
    render(<TransactionSummary accounts={new Map()} transaction={tx({ id: 't', type, amount })} />);
    expect(screen.getByText(expected)).toBeVisible();
  });
});
