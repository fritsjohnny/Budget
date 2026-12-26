// Extract only explicitly supplied calendar references to validate tool arguments.
// Intent classification remains the model's responsibility.
export function explicitReferences(text: string): string[] {
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const found = new Set<string>();
  const add = (year: string, month: string) => {
    const n = Number(month);
    if (n >= 1 && n <= 12) found.add(year + String(n).padStart(2, '0'));
  };
  const year = '(?:19|20|21)\\d{2}';
  for (const match of normalized.matchAll(new RegExp('(?:^|[^0-9])(' + year + ')[/.-]?(0[1-9]|1[0-2])(?=$|[^0-9])', 'g'))) {
    add(match[1], match[2]);
  }
  for (const match of normalized.matchAll(new RegExp('(?:^|[^0-9])(0?[1-9]|1[0-2])[/.-](' + year + ')(?=$|[^0-9])', 'g'))) {
    add(match[2], match[1]);
  }
  const names = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto',
    'setembro', 'outubro', 'novembro', 'dezembro'];
  const named = new RegExp('\\b(' + names.join('|') + ')\\s*(?:de\\s+|[/.-]\\s*)?(' + year + ')\\b', 'g');
  for (const match of normalized.matchAll(named)) add(match[2], String(names.indexOf(match[1]) + 1));
  return [...found];
}

export function referenceMatchesRequest(text: string, reference: string): boolean {
  const explicit = explicitReferences(text);
  return explicit.length === 0 || explicit.includes(reference);
}
