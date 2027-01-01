/** As “1,20 $”. */
export const formatDollars = (amount: number): string => `${amount.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
