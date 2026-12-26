export interface ReconciliationRequest {
  cardId: number; reference: string; postingId: number; purchaseDate: string; physicalCardId: number;
  lastFourDigits: string; description: string; installment: string; amount: number; occurrence: number;
}

export interface ReconciliationPreview {
  token: string;
  state: { fingerprint: string; postingDescription: string; postingAmount: number; existingPostingId: number | null; alreadyResolved: boolean };
}

// Require the actual imported row and its occurrence. Never infer occurrence from amount.
export function reconciliationRequest(cardId: number, reference: string, postingId: number | undefined,
  physicalCardId: number | undefined, occurrence: number | undefined,
  transaction: { purchaseDate: string | Date; lastFourDigits: string; description: string; installment: string; amountBrl: number }
): ReconciliationRequest | undefined {
  const day = typeof transaction.purchaseDate === 'string' ? transaction.purchaseDate.slice(0, 10) :
    [transaction.purchaseDate.getFullYear(), String(transaction.purchaseDate.getMonth() + 1).padStart(2, '0'),
      String(transaction.purchaseDate.getDate()).padStart(2, '0')].join('-');
  const parsed = new Date(day + 'T12:00:00Z');
  if (![cardId, postingId, physicalCardId].every(id => Number.isSafeInteger(id) && Number(id) > 0) ||
      !/^\d{4}(0[1-9]|1[0-2])$/.test(reference) || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day ||
      !/^\d{4}$/.test(transaction.lastFourDigits.trim()) || !transaction.description.trim() ||
      !Number.isFinite(transaction.amountBrl) || transaction.amountBrl <= 0 ||
      !Number.isSafeInteger(occurrence) || Number(occurrence) < 0) return undefined;
  return { cardId, reference, postingId: postingId!, physicalCardId: physicalCardId!, purchaseDate: day,
    lastFourDigits: transaction.lastFourDigits.trim(), description: transaction.description.trim(),
    installment: transaction.installment?.trim() ?? '', amount: transaction.amountBrl, occurrence: occurrence! };
}
