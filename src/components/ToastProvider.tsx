import { CheckCircle2, CircleAlert, X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createId } from '@/lib/id';
import { cn } from '@/lib/cn';

const MESSAGE_MS = 3_500;
/** Long enough to read the message and to reach the action or understand a refusal. */
const ACTION_MS = 8_000;

export interface ToastAction {
  label: string;
  /** Runs at most once. Resolves to the message shown next; a rejection shows its reason. */
  onAction: () => Promise<string>;
}

interface Toast {
  id: string;
  message: string;
  action?: ToastAction;
}

interface ToastContextValue {
  success: (message: string, action?: ToastAction) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const ToastItem = ({
  toast: { id, message, action },
  onRemove,
}: {
  toast: Toast;
  onRemove: (id: string) => void;
}) => {
  const messageId = useId();
  const actionButton = useRef<HTMLButtonElement>(null);
  const started = useRef(false);
  const timeLeft = useRef(action ? ACTION_MS : MESSAGE_MS);
  const [running, setRunning] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [outcome, setOutcome] = useState<{ message: string; failed: boolean } | null>(null);
  const paused = running || hovered || focused;
  const offered = outcome ? undefined : action;

  useEffect(() => {
    if (paused) return;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => onRemove(id), timeLeft.current);
    return () => {
      window.clearTimeout(timer);
      timeLeft.current = Math.max(0, timeLeft.current - (Date.now() - startedAt));
    };
  }, [id, onRemove, outcome, paused]);

  // The control that led here is usually gone, and the way to undo must not be a page of Tabs away.
  useEffect(() => actionButton.current?.focus({ preventScroll: true }), []);

  const run = async () => {
    if (!action || started.current) return;
    started.current = true;
    setRunning(true);
    let next: { message: string; failed: boolean };
    try {
      next = { message: await action.onAction(), failed: false };
    } catch (caught) {
      next = {
        message: caught instanceof Error ? caught.message : 'Radnja nije uspela. Pokušajte ponovo.',
        failed: true,
      };
    }
    timeLeft.current = next.failed ? ACTION_MS : MESSAGE_MS;
    setOutcome(next);
    setRunning(false);
    // The focused button is removed without a blur event.
    setFocused(false);
  };

  const Icon = outcome?.failed ? CircleAlert : CheckCircle2;

  return (
    <div
      className={cn(
        'flex items-center gap-3 rounded-2xl border bg-foreground px-4 py-3 text-sm font-semibold text-background shadow-xl',
        action ? 'pointer-events-auto' : 'pointer-events-none',
      )}
      role="status"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      // Focus given to a pointer user on arrival must not keep the message up forever.
      onFocus={(event) => setFocused(event.target.matches(':focus-visible'))}
      onBlur={() => setFocused(false)}
    >
      {offered ? null : (
        <Icon size={18} className={cn('shrink-0', !outcome?.failed && 'text-accent')} />
      )}
      <span id={messageId} className="min-w-0 flex-1 break-words">
        {outcome?.message ?? message}
      </span>
      {offered ? (
        <button
          ref={actionButton}
          className="pointer-events-auto -my-1 min-h-11 shrink-0 rounded-xl bg-background px-4 font-bold text-foreground focus-visible:outline-background!"
          onClick={() => void run()}
          aria-describedby={messageId}
          aria-busy={running}
        >
          {offered.label}
        </button>
      ) : null}
      <button
        className="pointer-events-auto -my-2 -mr-2 grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-background! disabled:opacity-45"
        // Closing now would hide the outcome, and a failure must be seen.
        disabled={running}
        onClick={() => onRemove(id)}
        aria-label="Zatvori obaveštenje"
      >
        <X size={16} />
      </button>
    </div>
  );
};

export const ToastProvider = ({ children }: { children: ReactNode }) => {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const remove = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);
  const success = useCallback((message: string, action?: ToastAction) => {
    setToasts((current) => [...current, { id: createId('toast'), message, action }]);
  }, []);
  const value = useMemo(() => ({ success }), [success]);

  return (
    <ToastContext.Provider value={value}>
      {/* First in the page, so that Tab continues at the navigation once a message is gone. */}
      <div
        className="pointer-events-none fixed inset-x-4 top-[max(0.75rem,env(safe-area-inset-top))] z-[80] mx-auto grid max-w-sm gap-2 md:top-21"
        aria-live="polite"
        aria-atomic="true"
      >
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onRemove={remove} />
        ))}
      </div>
      {children}
    </ToastContext.Provider>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export const useToast = (): ToastContextValue => {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast mora biti unutar ToastProvider-a.');
  return context;
};
