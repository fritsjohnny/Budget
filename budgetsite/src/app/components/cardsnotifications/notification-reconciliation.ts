import { Cards } from 'src/app/models/cards.model';
import { CardsPostings } from 'src/app/models/cardspostings.model';
import { CardsPhysicalCard } from 'src/app/models/cardsphysicalcard.model';
import { getC6NotePurchaseDate } from './c6-purchase';

export interface ReconciliationNotification {
  date: Date | string;
  amount: number;
  totalAmount?: number;
  description: string;
  note?: string;
  sourceAppPackageName?: string;
  notificationReceivedAt?: string;
  detectedPhysicalCardLastFourDigits?: string;
}

function normalize(value?: string): string {
  return (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

function purchaseDay(value: Date | string): string {
  // Datas sem fuso representam o dia local informado pela API.
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value)) {
    return value.slice(0, 10);
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function merchantFromNote(note?: string): string {
  const match = note?.match(/\bem\s+(.+?)\s+(?:foi\s+)?aprovada\b/i);
  return normalize(match?.[1]?.replace(/^\d+x\s+em\s+/i, ''));
}

function lastFour(note?: string): string | undefined {
  return note?.match(/cart[aã]o\s+final\s*[:#-]?\s*(\d{4})\b/i)?.[1];
}

// Elimine apenas origens comprovadamente de outro cartão antes de consultar finais físicos.
// A resolução definitiva continua usando resolveNotificationCard com todos os finais necessários.
export function couldBelongToCard(notification: ReconciliationNotification, selectedId: number, cards: Cards[]): boolean {
  const selected = cards.find(card => card.id === selectedId);
  const source = notification.sourceAppPackageName?.trim().toLowerCase();
  if (!selected || !source) return true;
  const mapped = cards.filter(card => card.appPackageName?.trim().toLowerCase() === source);
  if (mapped.length) return mapped.some(card => card.id === selectedId);
  const provider = ['picpay', 'c6', 'nubank'].find(name =>
    source.includes(name) || (name === 'nubank' && source === 'com.nu.production'));
  if (provider) {
    const fallback = cards.filter(card => !card.appPackageName && normalize(card.name).split(' ').includes(provider));
    if (fallback.length) return fallback.some(card => card.id === selectedId);
  }
  // Sem associação conhecida, o final físico ainda pode identificar o cartão.
  return !selected.appPackageName;
}

export function resolveNotificationCard(
  notification: ReconciliationNotification, cards: Cards[], physicalCards: CardsPhysicalCard[] = []
): Cards | undefined {
  const source = notification.sourceAppPackageName?.trim().toLowerCase();
  const final = notification.detectedPhysicalCardLastFourDigits ?? lastFour(notification.note);
  let candidates = source ? cards.filter(card => card.appPackageName?.trim().toLowerCase() === source) : [];
  if (!candidates.length && source) {
    const provider = ['picpay', 'c6', 'nubank'].find(name =>
      source.includes(name) || (name === 'nubank' && source === 'com.nu.production'));
    if (provider) candidates = cards.filter(card =>
      !card.appPackageName && normalize(card.name).split(' ').includes(provider));
  }
  const finalMatches = final ? physicalCards.filter(card => card.lastFourDigits?.trim() === final) : [];
  if (finalMatches.length) {
    const ids = new Set(finalMatches.map(card => card.cardId));
    candidates = candidates.length ? candidates.filter(card => ids.has(card.id!)) :
      cards.filter(card => ids.has(card.id!) && (!source || !card.appPackageName ||
        card.appPackageName.trim().toLowerCase() === source));
  }
  if (candidates.length !== 1) return undefined;
  if (final && physicalCards.some(card => card.cardId === candidates[0].id) &&
      !physicalCards.some(card => card.cardId === candidates[0].id && card.lastFourDigits?.trim() === final)) {
    return undefined;
  }
  return candidates[0].id ? candidates[0] : undefined;
}

function amountMatches(notification: ReconciliationNotification, posting: CardsPostings): boolean {
  const expected = notification.totalAmount ?? notification.amount;
  if (posting.parcelNumber && posting.parcelNumber > 1) return false;
  const amounts = posting.totalAmount != null
    ? [posting.totalAmount]
    : [posting.amount * (posting.parcels ?? 1)];
  return expected > 0 && amounts.some(amount =>
    typeof amount === 'number' && amount > 0 && Math.abs(amount - expected) < 0.011);
}

function matchStrength(
  notification: ReconciliationNotification, posting: CardsPostings, cards: Cards[], physicalCards: CardsPhysicalCard[]
): number {
  if (!posting.id || !amountMatches(notification, posting)) return 0;
  const c6PurchaseDate = getC6NotePurchaseDate(notification.note);
  const postingPurchaseDate = c6PurchaseDate ? getC6NotePurchaseDate(posting.note) : null;
  const notificationDay = purchaseDay(c6PurchaseDate ?? notification.notificationReceivedAt ?? notification.date);
  if (!notificationDay || notificationDay !== purchaseDay(postingPurchaseDate ?? posting.date)) return 0;

  const source = notification.sourceAppPackageName?.trim().toLowerCase();
  const card = cards.find(item => item.id === posting.cardId) ?? posting.card;
  const physical = posting.physicalCard ? [...physicalCards, posting.physicalCard] : physicalCards;
  const resolvedCard = resolveNotificationCard(notification, cards, physical);
  if (!resolvedCard?.id || resolvedCard.id !== posting.cardId) return 0;
  const cardSource = card?.appPackageName?.trim().toLowerCase();
  if (source && cardSource && source !== cardSource) return 0;
  const mappedCards = source ? cards.filter(item => item.appPackageName?.trim().toLowerCase() === source) : [];
  if (mappedCards.length && !mappedCards.some(item => item.id === posting.cardId)) return 0;
  const notificationLastFour = notification.detectedPhysicalCardLastFourDigits ?? lastFour(notification.note);
  const postingLastFour = posting.physicalCard?.lastFourDigits ?? posting.detectedPhysicalCardLastFourDigits ?? lastFour(posting.note);
  if (notificationLastFour && postingLastFour && notificationLastFour !== postingLastFour) return 0;
  const sameCard = resolvedCard.id === posting.cardId;
  const originalNote = normalize(notification.note);
  const sameNote = !!originalNote && originalNote === normalize(posting.note);
  const merchant = normalize(notification.description);
  const sameMerchant = !!merchant && (merchant === normalize(posting.description) || merchant === merchantFromNote(posting.note));
  if (!sameCard || (!sameNote && !sameMerchant)) return 0;

  const received = c6PurchaseDate ?? (notification.notificationReceivedAt ? new Date(notification.notificationReceivedAt) : null);
  const posted = postingPurchaseDate ?? new Date(posting.date);
  const dateOnly = typeof posting.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(posting.date);
  const hasPostingTime = !dateOnly && !Number.isNaN(posted.getTime()) &&
    (posted.getHours() !== 0 || posted.getMinutes() !== 0 || posted.getSeconds() !== 0);
  if (received && !Number.isNaN(received.getTime()) && hasPostingTime) {
    if (Math.abs(received.getTime() - posted.getTime()) > 5 * 60 * 1000) return 0;
    return sameNote ? 4 : 3;
  }
  // Sem horário na data do lançamento, a exclusividade é verificada no conjunto inteiro.
  return sameNote && sameCard ? 2 : sameCard && sameMerchant ? 1 : 0;
}

export function reconcileNotificationPostings(
  notifications: ReconciliationNotification[], postings: CardsPostings[], cards: Cards[], reservedIds: Set<number> = new Set(),
  physicalCards: CardsPhysicalCard[] = []
): Map<number, number> {
  const matches = notifications.map(notification => postings
    .filter(posting => !!posting.id && !reservedIds.has(posting.id))
    .map(posting => ({ id: posting.id!, strength: matchStrength(notification, posting, cards, physicalCards) }))
    .filter(item => item.strength > 0));
  const result = new Map<number, number>();
  matches.forEach((candidates, index) => {
    if (!candidates.length) return;
    const best = Math.max(...candidates.map(item => item.strength));
    const strongest = candidates.filter(item => item.strength === best);
    if (strongest.length !== 1) return;
    const id = strongest[0].id;
    const competing = matches.filter(items => items.some(item => item.id === id && item.strength >= best));
    if (competing.length === 1) result.set(index, id);
  });
  return result;
}

export function hasPossibleNotificationPosting(
  notification: ReconciliationNotification, postings: CardsPostings[], cards: Cards[], physicalCards: CardsPhysicalCard[] = []
): boolean {
  return postings.some(posting => matchStrength(notification, posting, cards, physicalCards) > 0);
}
