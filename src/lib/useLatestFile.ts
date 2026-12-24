import { useCallback, useEffect, useMemo, useRef } from 'react';

/**
 * Reads chosen files so that only the last choice counts. A slower earlier file, a cancelled read
 * and a read that outlives the screen all give `undefined`, whether they succeed or fail.
 */
export const useLatestFile = () => {
  const latest = useRef(0);
  const cancel = useCallback(() => {
    latest.current += 1;
  }, []);
  const read = useCallback(async (file: File): Promise<string | undefined> => {
    const current = ++latest.current;
    try {
      const text = await file.text();
      return current === latest.current ? text : undefined;
    } catch {
      if (current !== latest.current) return undefined;
      throw new Error('Fajl nije pročitan. Izaberite ga ponovo.');
    }
  }, []);
  useEffect(() => cancel, [cancel]);
  return useMemo(() => ({ read, cancel }), [cancel, read]);
};
