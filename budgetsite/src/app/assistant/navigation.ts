export type BudgetDestination = 'summary' | 'budget' | 'accounts' | 'cards' | 'reports' | 'annual-savings';
export interface NavigationProposal {
  action: 'navigate'; destination: BudgetDestination; reference?: string; recordType?: 'expense' | 'income'; recordId?: number;
}

// Only known internal routes are reachable. A record can be focused only in Budget.
export function parseNavigation(value: any): NavigationProposal {
  const destinations: string[] = ['summary', 'budget', 'accounts', 'cards', 'reports', 'annual-savings'];
  if (!value || value.action !== 'navigate' || !destinations.includes(value.destination) ||
      (value.reference != null && (typeof value.reference !== 'string' || !/^\d{4}(0[1-9]|1[0-2])$/.test(value.reference))) ||
      ((value.recordType != null || value.recordId != null) && (value.destination !== 'budget' ||
        !['expense', 'income'].includes(value.recordType) || !Number.isSafeInteger(value.recordId) || value.recordId <= 0)))
    throw new Error('Destino inválido');
  return { action: 'navigate', destination: value.destination, reference: value.reference ?? undefined,
    recordType: value.recordType ?? undefined, recordId: value.recordId ?? undefined };
}

export function navigationQuery(target: NavigationProposal): Record<string, string> {
  const query: Record<string, string> = {};
  if (target.reference) query['reference'] = target.reference;
  if (target.recordType && target.recordId) {
    query['focusType'] = target.recordType;
    query['focusId'] = String(target.recordId);
  }
  return query;
}
