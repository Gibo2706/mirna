import { useLayoutEffect, useRef } from 'react';

interface DialogSession {
  order: number;
  open: boolean;
  opener: Element | null;
  /** The dialog that was open, or just closing, when this one opened. */
  parent?: DialogSession;
}

let sessions: DialogSession[] = [];
let nextOrder = 0;

const takesFocus = (element: Element | null): boolean => {
  if (!(element instanceof HTMLElement) || element === document.body || !element.isConnected) {
    return false;
  }
  element.focus({ preventScroll: true });
  return document.activeElement === element;
};

/**
 * Radix returns focus only to its own trigger, and Mirna opens dialogs from state.
 * This remembers what was focused on opening. If that was inside a dialog that has
 * closed since, focus goes back to whatever opened that dialog.
 */
export const useReturnFocus = (open: boolean): ((event: Event) => void) => {
  const current = useRef<DialogSession | null>(null);

  // Runs before Radix mounts the content through its portal and moves the focus.
  useLayoutEffect(() => {
    if (!open) return;
    const session: DialogSession = {
      order: nextOrder++,
      open: true,
      opener: document.activeElement,
      parent: sessions.at(-1),
    };
    sessions.push(session);
    current.current = session;
    return () => {
      session.open = false;
    };
  }, [open]);

  return (event) => {
    const closed = current.current;
    if (!closed || closed.open) return;
    const replaced = sessions.some((session) => session.open && session.order > closed.order);
    // Something else took the focus while the dialog was still animating out.
    const moved = document.activeElement !== document.body;
    if (replaced || moved) return;
    for (let session: DialogSession | undefined = closed; session; session = session.parent) {
      // An open dialog keeps the focus inside itself.
      if (session.open) break;
      if (takesFocus(session.opener)) {
        event.preventDefault();
        break;
      }
    }
    sessions = sessions.filter((session) => session.open);
  };
};
