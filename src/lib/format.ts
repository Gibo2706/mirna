export const formatRsd = (value: number): string =>
  `${new Intl.NumberFormat('sr-Latn-RS', {
    maximumFractionDigits: 0,
  }).format(value)} RSD`;

export const formatSignedRsd = (value: number): string =>
  `${value > 0 ? '+' : ''}${formatRsd(value)}`;

export const formatCompactRsd = (value: number): string =>
  new Intl.NumberFormat('sr-Latn-RS', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

export const formatByteSize = (value: number): string => {
  let size = Math.max(0, value);
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${new Intl.NumberFormat('sr-Latn-RS', {
    maximumFractionDigits: unitIndex === 0 ? 0 : 1,
  }).format(size)} ${BYTE_UNITS[unitIndex]}`;
};

export const formatBackupAgeMessage = (daysSinceBackup: number): string => {
  const days = Math.max(0, Math.floor(daysSinceBackup));
  if (days === 0) return 'Backup je svež — napravljen danas.';
  if (days === 1) return 'Backup je napravljen pre 1 dan.';
  if (days <= 7) return `Backup je svež — napravljen pre ${days} dana.`;
  return `Poslednji backup je napravljen pre ${days} dana. Vreme je za novu kopiju.`;
};

export const parseIntegerInput = (value: string): number => {
  const text = value.trim();
  if (!text) return 0;
  // Accept whole dinars, including pasted Serbian currency formatting.
  // Dropping punctuation indiscriminately would turn 12,50 into 1,250 dinars.
  if (!/^-?(?:\d+|\d{1,3}(?:\.\d{3})+|\d{1,3}(?:\s\d{3})+)(?:,0{1,2})?(?:\s*RSD)?$/i.test(text)) {
    return Number.NaN;
  }
  const amount = Number(text.replace(/(?:,0{1,2})?(?:\s*RSD)?$/i, '').replace(/[.\s]/g, ''));
  return Number.isSafeInteger(amount) ? amount : Number.NaN;
};
