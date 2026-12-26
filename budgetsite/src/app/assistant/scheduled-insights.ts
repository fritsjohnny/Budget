import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalInsight } from './insights';

interface ScheduledInsightsPlugin {
  configure(options: { enabled: boolean; ownerId?: string; summary?: string }): Promise<void>;
  getSummary(options: { ownerId: string }): Promise<{ summary: string; updatedAt: string }>;
  consumeOpen(): Promise<{ open: boolean }>;
}

const ScheduledInsights = registerPlugin<ScheduledInsightsPlugin>('BudgetScheduledInsights');

// Only aggregate insight text is stored. Never include source records or identifiers.
export function insightSummary(insights: LocalInsight[]): string {
  return insights.map(item => item.text).join('\n').slice(0, 2000);
}

export class ScheduledLocalInsights {
  static async consumeOpen(): Promise<boolean> {
    if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('BudgetScheduledInsights')) return false;
    try { return (await ScheduledInsights.consumeOpen()).open === true; } catch { return false; }
  }
  static async configure(enabled: boolean, insights: LocalInsight[] = [], ownerId?: string): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    if (!Capacitor.isPluginAvailable('BudgetScheduledInsights')) throw new Error('Agendamento indisponível');
    if (enabled && !ownerId) throw new Error('Sessão indisponível');
    await ScheduledInsights.configure({ enabled, ownerId, summary: enabled ? insightSummary(insights) : undefined });
  }

  static async read(ownerId?: string): Promise<{ summary: string; updatedAt: string } | undefined> {
    if (!ownerId || !Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('BudgetScheduledInsights')) return undefined;
    try {
      const result = await ScheduledInsights.getSummary({ ownerId });
      return result.summary ? { summary: result.summary.slice(0, 2000), updatedAt: result.updatedAt } : undefined;
    } catch { return undefined; }
  }
}
