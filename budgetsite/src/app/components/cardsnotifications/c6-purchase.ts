const locations = [
  'Rio Branco', 'Maceió', 'Macapá', 'Manaus', 'Salvador', 'Fortaleza',
  'Brasília', 'Vitória', 'Goiânia', 'São Luís', 'Cuiabá', 'Campo Grande',
  'Belo Horizonte', 'Belém', 'João Pessoa', 'Curitiba', 'Recife', 'Teresina',
  'Rio de Janeiro', 'Natal', 'Porto Alegre', 'Porto Velho', 'Boa Vista',
  'Florianópolis', 'São Paulo', 'Aracaju', 'Palmas', 'Joinville', 'Osasco'
];

function fold(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function normalizeC6Merchant(value: string): string {
  const merchant = value.replace(/\s+/g, ' ').trim();
  const country = merchant.match(/(?:,\s*|\s+)(BRA|USA|SP|RJ|MG|AM|CE|PE|BA|DF)\s*[,.]*$/i);
  const beforeCountry = country ? merchant.slice(0, country.index).trim().replace(/,$/, '').trim() : merchant;
  const words = beforeCountry.split(/[\s,]+/);
  for (const location of locations) {
    const count = location.split(' ').length;
    const tail = words.slice(-count).join(' ');
    if (fold(tail) !== fold(location) || words.length <= count) continue;
    const prefix = beforeCountry.slice(0, beforeCountry.length - tail.length);
    if (country || /,\s*$/.test(prefix)) return prefix.replace(/[,\s]+$/, '').trim();
  }
  return merchant;
}

export function parseC6PurchaseDate(day: string, time: string): Date | null {
  const parts = day.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  const clock = time.match(/^(\d{2}):(\d{2})$/);
  if (!parts || !clock) return null;
  const [, d, m, y] = parts;
  const [, h, min] = clock;
  const date = new Date(Number(y), Number(m) - 1, Number(d), Number(h), Number(min));
  return date.getFullYear() === Number(y) && date.getMonth() === Number(m) - 1 &&
    date.getDate() === Number(d) && date.getHours() === Number(h) && date.getMinutes() === Number(min)
    ? date : null;
}

export function parseC6Purchase(note: string): {
  lastFour: string; amount: number; merchant: string; purchaseDate?: Date;
} | null {
  const match = note.match(/^\s*compra\s+aprovada\s+no\s+cart[aã]o\s+final\s+(\d{4}),?\s+de\s+R\$\s*(\d+(?:\.\d{3})*(?:,\d{2})?),?\s+em\s+([\s\S]+?)\s*$/i);
  if (!match) return null;
  let merchant = match[3];
  const suffix = merchant.match(/,\s*em\s+(\d{2}\/\d{2}\/\d{4}),\s*às\s+(\d{2}:\d{2})\.?\s*$/i);
  let purchaseDate: Date | undefined;
  if (suffix) {
    const date = parseC6PurchaseDate(suffix[1], suffix[2]);
    if (!date) return null;
    purchaseDate = date;
    merchant = merchant.slice(0, suffix.index);
  } else if (/,\s*em\s+\d{1,2}\//i.test(merchant)) {
    return null;
  }
  merchant = normalizeC6Merchant(merchant);
  const amount = Number(match[2].replace(/\./g, '').replace(',', '.'));
  if (!merchant || !Number.isFinite(amount) || amount <= 0) return null;
  return { lastFour: match[1], amount, merchant, purchaseDate };
}

export function getC6NotePurchaseDate(note?: string): Date | null {
  if (!note) return null;
  const current = parseC6Purchase(note);
  if (current?.purchaseDate) return current.purchaseDate;
  if (!/cart[aã]o\s+final\s+\d{4}/i.test(note) || !/no valor de R\$/i.test(note)) return null;
  const old = note.match(/\bdia\s+(\d{2}\/\d{2}\/\d{4})\s+às\s+(\d{2}:\d{2})/i);
  return old ? parseC6PurchaseDate(old[1], old[2]) : null;
}
