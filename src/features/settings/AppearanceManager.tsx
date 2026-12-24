import { Laptop, Moon, Sun } from 'lucide-react';
import type { Appearance, FinanceSnapshot } from '@/domain/types';
import { updateSettings } from '@/db/commands';
import { SettingsLayout } from '@/components/SettingsLayout';

const options: Array<{ value: Appearance; label: string; detail?: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Svetli', icon: Sun },
  { value: 'dark', label: 'Tamni', icon: Moon },
  {
    value: 'system',
    label: 'Automatski',
    detail: 'Prati podešavanje telefona ili računara',
    icon: Laptop,
  },
];

export const AppearanceManager = ({ snapshot }: { snapshot: FinanceSnapshot }) => (
  <SettingsLayout title="Izgled">
    <div className="max-w-2xl divide-y border-y">
      {options.map(({ value, label, detail, icon: Icon }) => {
        const active = snapshot.settingsRecord.appearance === value;
        return (
          <button
            key={value}
            className="finance-row min-h-16"
            aria-pressed={active}
            onClick={() => void updateSettings({ appearance: value })}
          >
            <Icon size={19} className="shrink-0 text-muted" />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{label}</span>
              {detail ? <span className="mt-0.5 block text-sm text-muted">{detail}</span> : null}
            </span>
            <span
              className={`size-5 shrink-0 rounded-full border-2 p-1 ${active ? 'border-accent' : 'border-muted'}`}
            >
              {active ? <span className="block size-full rounded-full bg-accent" /> : null}
            </span>
          </button>
        );
      })}
    </div>
  </SettingsLayout>
);
