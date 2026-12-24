import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast, type ToastAction } from './ToastProvider';

const Page = ({ action }: { action?: ToastAction }) => {
  const { success } = useToast();
  return (
    <>
      <button onClick={() => success('Obrisano: Kafa', action)}>Obriši</button>
      <button>Drugo</button>
    </>
  );
};
const show = (action?: ToastAction) => {
  render(
    <ToastProvider>
      <Page action={action} />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Obriši' }));
};
const undoAction = (onAction = vi.fn(() => Promise.resolve('Vraćeno: Kafa'))) => ({
  label: 'Vrati',
  onAction,
});
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const undo = () => screen.getByRole('button', { name: 'Vrati' });
/** jsdom cannot tell a keyboard from a pointer, so the test says which one it is. */
const focusedBy = (keyboard: boolean) => {
  const matches = Reflect.get(Element.prototype, 'matches');
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector) {
    return selector === ':focus-visible' ? keyboard : matches.call(this, selector);
  });
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('toast', () => {
  it('stays as it was without an action', async () => {
    show();
    expect(screen.getByRole('status')).toHaveTextContent('Obrisano: Kafa');
    expect(screen.queryByRole('button', { name: 'Vrati' })).toBeNull();
    await pass(3_400);
    expect(screen.getByText('Obrisano: Kafa')).toBeVisible();
    await pass(200);
    expect(screen.queryByText('Obrisano: Kafa')).toBeNull();
  });

  it('offers its action for eight seconds in a live region', async () => {
    focusedBy(false);
    show(undoAction());
    expect(undo().closest('[aria-live="polite"]')).not.toBeNull();
    expect(undo()).toHaveAccessibleDescription('Obrisano: Kafa');
    await pass(7_900);
    expect(undo()).toBeVisible();
    await pass(200);
    expect(screen.queryByRole('button', { name: 'Vrati' })).toBeNull();
  });

  it('gives a keyboard user the action at once and waits while it has the focus', async () => {
    focusedBy(true);
    show(undoAction());
    expect(undo()).toHaveFocus();
    await pass(60_000);
    expect(undo()).toBeVisible();
    act(() => screen.getByRole('button', { name: 'Drugo' }).focus());
    await pass(7_900);
    expect(undo()).toBeVisible();
    await pass(200);
    expect(screen.queryByRole('button', { name: 'Vrati' })).toBeNull();
  });

  it('counts only the time the pointer is elsewhere', async () => {
    focusedBy(false);
    show(undoAction());
    await pass(5_000);
    fireEvent.pointerEnter(screen.getByRole('status'));
    await pass(30_000);
    fireEvent.pointerLeave(screen.getByRole('status'));
    await pass(2_900);
    expect(undo()).toBeVisible();
    await pass(200);
    expect(screen.queryByRole('button', { name: 'Vrati' })).toBeNull();
  });

  it('runs the action once for two quick taps and says what happened', async () => {
    const action = undoAction();
    show(action);
    const button = undo();
    fireEvent.click(button);
    fireEvent.click(button);
    await pass(0);
    expect(action.onAction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Vraćeno: Kafa');
    expect(screen.queryByRole('button', { name: 'Vrati' })).toBeNull();
    await pass(3_600);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not disappear while the action is still running', async () => {
    focusedBy(false);
    let finish: (message: string) => void = () => undefined;
    show(undoAction(vi.fn(() => new Promise<string>((done) => (finish = done)))));
    fireEvent.click(undo());
    await pass(20_000);
    finish('Vraćeno: Kafa');
    await pass(0);
    expect(screen.getByText('Vraćeno: Kafa')).toBeVisible();
  });

  it('cannot be closed while the action runs, so a failure is always shown', async () => {
    focusedBy(false);
    let refuse: (reason: Error) => void = () => undefined;
    show(undoAction(vi.fn(() => new Promise<string>((_, reject) => (refuse = reject)))));
    fireEvent.click(undo());
    const close = screen.getByRole('button', { name: 'Zatvori obaveštenje' });
    expect(close).toBeDisabled();
    fireEvent.click(close);
    refuse(new Error('Vraćanje nije uspelo.'));
    await pass(0);
    expect(screen.getByRole('status')).toHaveTextContent('Vraćanje nije uspelo.');
    fireEvent.click(screen.getByRole('button', { name: 'Zatvori obaveštenje' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('explains a refused action and leaves time to read it', async () => {
    show(undoAction(vi.fn(() => Promise.reject(new Error('Obaveza je ponovo plaćena.')))));
    fireEvent.click(undo());
    await pass(0);
    expect(screen.getByRole('status')).toHaveTextContent('Obaveza je ponovo plaćena.');
    expect(screen.queryByRole('button', { name: 'Vrati' })).toBeNull();
    await pass(7_900);
    expect(screen.getByRole('status')).toBeVisible();
    await pass(200);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
