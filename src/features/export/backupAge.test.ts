import { describe, expect, it } from 'vitest';
import { backupAge } from './backupAge';

const now = new Date(2032, 6, 20, 9, 0);
const at = (day: number, hour = 12) => new Date(2032, 6, day, hour).toISOString();

describe('backupAge', () => {
  it('counts calendar days, so a copy from last evening is not called today', () => {
    expect(backupAge(at(20, 8), now)).toEqual({ days: 0, label: 'danas' });
    expect(backupAge(at(19, 22), now)).toEqual({ days: 1, label: 'juče' });
    expect(backupAge(at(12), now)).toEqual({ days: 8, label: 'pre 8 dana' });
  });

  it('treats a missing copy and a clock that moved back safely', () => {
    expect(backupAge(undefined, now)).toBeNull();
    expect(backupAge(at(22), now)).toEqual({ days: 0, label: 'danas' });
  });
});
