import { Component, computed, inject, signal } from '@angular/core';
import { Module8RuleType } from '../../../core/models/module8.model';
import { MENU_IMAGES } from '../../../core/models/module8-images';
import { Module8SubstitutionService } from '../../../services/module8-substitution.service';

@Component({
  selector: 'app-substitution-suggestion',
  imports: [],
  templateUrl: './substitution-suggestion.html',
  styleUrl: './substitution-suggestion.css',
})
export class SubstitutionSuggestion {
  readonly substitution = inject(Module8SubstitutionService);

  readonly ruleType = signal<Module8RuleType>('preferred');
  readonly savingRule = signal(false);
  readonly ruleMessage = signal<string | null>(null);
  private readonly pickedTarget = signal<number | null>(null);

  readonly unavailableItems = this.substitution.unavailableItems;
  readonly unavailableItem = this.substitution.unavailableItem;
  readonly suggestions = this.substitution.suggestions;
  readonly rules = this.substitution.itemRules;
  readonly log = this.substitution.log;
  readonly acceptanceRate = this.substitution.acceptanceRate;

  readonly targetOptions = computed(() =>
    this.substitution.menuItems().filter((m) =>
      m.isAvailable
      && m.id !== this.unavailableItem()?.id
      && m.category === this.unavailableItem()?.category,
    ),
  );
  readonly target = computed(() => {
    const options = this.targetOptions();
    const picked = options.find((item) => item.id === this.pickedTarget());
    return picked?.id ?? options[0]?.id ?? null;
  });

  image(name: string): string {
    return MENU_IMAGES[name] ?? '';
  }

  hideImg(e: Event): void {
    (e.target as HTMLImageElement).style.display = 'none';
  }

  select(id: number): void {
    this.substitution.select(id);
    this.pickedTarget.set(null);
  }

  setRuleType(e: Event): void {
    this.ruleType.set((e.target as HTMLSelectElement).value as Module8RuleType);
  }

  setTarget(e: Event): void {
    this.pickedTarget.set(Number((e.target as HTMLSelectElement).value));
  }

  async saveRule(): Promise<void> {
    const t = this.target();
    if (t === null || this.savingRule()) return;
    this.savingRule.set(true);
    this.ruleMessage.set(null);
    try {
      await this.substitution.saveRule(this.ruleType(), t);
    } catch (error) {
      console.error('saveRule failed', error);
      const message = error instanceof Error && error.message.startsWith('Rule saved,')
        ? error.message
        : 'Could not save this rule. Check your connection or permissions, then try again.';
      this.ruleMessage.set(message);
    } finally {
      this.savingRule.set(false);
    }
  }

  async removeRule(id: number): Promise<void> {
    if (this.savingRule()) return;
    this.savingRule.set(true);
    this.ruleMessage.set(null);
    try {
      await this.substitution.removeRule(id);
    } catch (error) {
      console.error('removeRule failed', error);
      const message = error instanceof Error && error.message.startsWith('Rule removed,')
        ? error.message
        : 'Could not remove this rule. Check your connection or permissions, then try again.';
      this.ruleMessage.set(message);
    } finally {
      this.savingRule.set(false);
    }
  }

  menuItemName(id: number): string {
    return this.substitution.menuItemName(id);
  }

  ruleDescription = (r: Parameters<Module8SubstitutionService['ruleDescription']>[0]) =>
    this.substitution.ruleDescription(r);

  // ─── Substitution history: one short row per change, newest first ───
  readonly showAllHistory = signal(false);
  private readonly HISTORY_PREVIEW = 6;

  /** One row per batch of suggestions. A row is dropped when it recommends the same dish as the previous one for the same item. */
  readonly history = computed(() => {
    const batches = new Map<string, { dishId: number; shownAt: Date; topId: number; topRank: number }>();
    for (const e of this.log()) {
      const key = `${e.unavailableMenuItemId}|${e.shownAt.getTime()}`;
      const b = batches.get(key);
      if (!b) {
        batches.set(key, { dishId: e.unavailableMenuItemId, shownAt: e.shownAt, topId: e.suggestedMenuItemId, topRank: e.rank });
      } else if (e.rank < b.topRank) {
        b.topId = e.suggestedMenuItemId;
        b.topRank = e.rank;
      }
    }
    const oldestFirst = [...batches.values()].sort((a, b) => a.shownAt.getTime() - b.shownAt.getTime());
    const lastPick = new Map<number, number>();
    const rows: { key: string; dish: string; recommended: string; shownAt: Date }[] = [];
    for (const b of oldestFirst) {
      if (lastPick.get(b.dishId) === b.topId) continue;
      lastPick.set(b.dishId, b.topId);
      rows.push({
        key: `${b.dishId}|${b.shownAt.getTime()}`,
        dish: this.menuItemName(b.dishId),
        recommended: this.menuItemName(b.topId),
        shownAt: b.shownAt,
      });
    }
    return rows.reverse();
  });

  readonly visibleHistory = computed(() =>
    this.showAllHistory() ? this.history() : this.history().slice(0, this.HISTORY_PREVIEW),
  );

  toggleHistory(): void {
    this.showAllHistory.update((v) => !v);
  }

  /** "Today, 10:27 AM" or "Nov 24, 3:29 AM" */
  formatWhen(d: Date): string {
    const time = d.toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === new Date().toDateString()) return `Today, ${time}`;
    return `${d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })}, ${time}`;
  }

  formatTime(d: Date): string {
    return this.substitution.formatTime(d);
  }

  outcome(a: boolean | null): string {
    return a === null ? 'Awaiting customer' : a ? 'Accepted' : 'Skipped';
  }
    pickUnavailable(e: Event): void {
    this.select(Number((e.target as HTMLSelectElement).value));
  }

  ruleTypeLabel(type: Module8RuleType): string {
    return type === 'preferred' ? 'Preferred substitute' : 'Substitute excluded';
  }
}