import { StrictMode, useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';
import { Sheet } from './Sheet';

/** Details sheet that can open a confirmation on top or hand over to another dialog. */
const Flow = () => {
  const [details, setDetails] = useState(false);
  const [repeat, setRepeat] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rowShown, setRowShown] = useState(true);
  return (
    <>
      {rowShown ? <button onClick={() => setDetails(true)}>Red</button> : null}
      <button>Drugo</button>
      <Sheet open={details} onOpenChange={setDetails} title="Detalji">
        <button disabled={saving} onClick={() => setConfirm(true)}>
          Sačuvaj
        </button>
        <button
          onClick={() => {
            setDetails(false);
            setRepeat(true);
          }}
        >
          Ponovi
        </button>
        <button
          onClick={() => {
            setDetails(false);
            setConfirm(true);
          }}
        >
          Obriši
        </button>
        <button onClick={() => setRowShown(false)}>Ukloni red</button>
      </Sheet>
      <Sheet open={repeat} onOpenChange={setRepeat} title="Ponavljanje">
        <input aria-label="Iznos" autoFocus />
      </Sheet>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Potvrda"
        description="Potvrdite radnju."
        confirmLabel="Potvrdi"
        onConfirm={() => {
          setSaving(true);
          setDetails(false);
        }}
      />
    </>
  );
};

const start = async () => {
  const user = userEvent.setup();
  render(<Flow />, { wrapper: StrictMode });
  const row = screen.getByRole('button', { name: 'Red' });
  row.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('dialog', { name: 'Detalji' })).toBeVisible();
  const press = async (name: string) => {
    screen.getByRole('button', { name }).focus();
    await user.keyboard('{Enter}');
  };
  return { user, row, press };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('focus after a dialog closes', () => {
  it('returns to the element that opened the sheet', async () => {
    const { user, row } = await start();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('returns to the sheet under a confirmation, then to the row', async () => {
    const { user, row, press } = await start();
    await press('Sačuvaj');
    expect(screen.getByRole('alertdialog')).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sačuvaj' })).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('returns to the row when confirming also closes the sheet', async () => {
    const { row, press } = await start();
    await press('Sačuvaj');
    await press('Potvrdi');
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(row).toHaveFocus();
  });

  it('keeps focus in the next sheet, then returns to the original row', async () => {
    const { user, row, press } = await start();
    await press('Ponovi');
    await settle();
    expect(screen.getByLabelText('Iznos')).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('returns to the row when a confirmation that replaced the sheet is cancelled', async () => {
    const { row, press } = await start();
    await press('Obriši');
    await settle();
    expect(screen.getByRole('button', { name: 'Otkaži' })).toHaveFocus();
    await press('Otkaži');
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('does not take focus from something focused after closing', async () => {
    const { user } = await start();
    await user.keyboard('{Escape}');
    const other = screen.getByRole('button', { name: 'Drugo' });
    other.focus();
    await settle();
    expect(other).toHaveFocus();
  });

  it('leaves focus alone when the opener is gone', async () => {
    const { user, press } = await start();
    await press('Ukloni red');
    await user.keyboard('{Escape}');
    await settle();
    expect(document.body).toHaveFocus();
  });
});
