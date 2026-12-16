import {
  forwardRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { parseIntegerInput } from '@/lib/format';
import { cn } from '@/lib/cn';

export const Field = ({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) => (
  <label className="grid min-w-0 gap-1.5 text-sm font-medium">
    <span>{label}</span>
    {children}
    {error ? (
      <span className="text-xs font-normal text-danger">{error}</span>
    ) : hint ? (
      <span className="text-xs font-normal text-muted">{hint}</span>
    ) : null}
  </label>
);

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, onChange, onBlur, value, ...props }, ref) => {
    // Money fields are controlled by numeric state. Keep incomplete or invalid
    // drafts editable without passing a different amount to the form.
    const [draft, setDraft] = useState<string>();
    const money = props.inputMode === 'numeric';
    const message = 'Unesite ceo iznos u dinarima, na primer 1.250 RSD.';
    const invalid = money && draft !== undefined;
    return (
      <>
        <input
          ref={ref}
          className={cn(
            'min-h-12 min-w-0 w-full rounded-xl border bg-surface px-3.5 text-base text-foreground placeholder:text-muted',
            className,
          )}
          {...props}
          value={invalid ? draft : value}
          aria-invalid={invalid || props['aria-invalid']}
          onBlur={invalid ? undefined : onBlur}
          onChange={
            money
              ? (event) => {
                  const text = event.currentTarget.value;
                  const valid = Number.isSafeInteger(parseIntegerInput(text));
                  event.currentTarget.setCustomValidity(valid ? '' : message);
                  setDraft(valid ? undefined : text);
                  if (valid) onChange?.(event);
                }
              : onChange
          }
        />
        {invalid && (
          <span role="alert" className="text-xs text-danger">
            {message}
          </span>
        )}
      </>
    );
  },
);
Input.displayName = 'Input';

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(
        'min-h-12 min-w-0 w-full rounded-xl border bg-surface px-3 text-base',
        className,
      )}
      {...props}
    >
      {children}
    </select>
  ),
);
Select.displayName = 'Select';

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'min-h-24 w-full resize-y rounded-xl border bg-surface px-3.5 py-3 text-base placeholder:text-muted/70',
      className,
    )}
    {...props}
  />
));
Textarea.displayName = 'Textarea';
