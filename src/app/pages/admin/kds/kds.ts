import { CommonModule } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { categories, MenuCategory } from '../../../core/models/menu.model';
import { KitchenTicket, TicketCategory, TicketStage } from '../../../core/models/ticket.model';
import { KitchenTicketService } from '../../../services/kitchen-ticket.service';

const ticketCategoryByMenuCategory: Record<MenuCategory, TicketCategory> = {
  Pampagana: 'PAMPAGANA',
  Sabaw: 'SABAW',
  Ulam: 'ULAM',
  'Kanin & Pansit': 'KANIN & PANSIT',
  Merienda: 'MERIENDA',
  Inumin: 'INUMIN',
};

const categoryIcons: Record<MenuCategory, string> = {
  Pampagana: '\u{1F957}',
  Sabaw: '\u{1F372}',
  Ulam: '\u{1F356}',
  'Kanin & Pansit': '\u{1F35A}',
  Merienda: '\u{1F96E}',
  Inumin: '\u{1F964}',
};

@Component({
  imports: [CommonModule],
  selector: 'app-kds',
  styleUrl: './kds.css',
  templateUrl: './kds.html',
})
export class Kds {
  readonly ticketService = inject(KitchenTicketService);
  readonly filters = ['All', 'Pending', 'Preparing', 'Ready', 'Served'] as const;
  readonly activeFilter = signal<(typeof this.filters)[number]>('All');
  readonly categories = categories;
  readonly activeCategory = signal<MenuCategory | null>(null);
  readonly categoryFilterOpen = signal(false);
  readonly clock = signal(new Date());
  readonly counts = this.ticketService.counts;
  readonly acknowledgingTicketId = signal<string | null>(null);
  readonly acknowledgeError = signal('');

async acknowledgeCancellation(ticketId: string): Promise<void> {
  if (this.acknowledgingTicketId() !== null) return;

  this.acknowledgingTicketId.set(ticketId);
  this.acknowledgeError.set('');

  try {
    await this.ticketService.acknowledgeCancellation(ticketId);
  } catch {
    this.acknowledgeError.set('Could not acknowledge the cancellation. Please try again.');
  } finally {
    this.acknowledgingTicketId.set(null);
  }
}
    readonly visibleTickets = computed(() => {
    const filter = this.activeFilter();
    const category = this.activeCategory();
    const tickets = this.ticketService.tickets();
    const filtered = tickets.filter((ticket) =>
      (filter === 'All' || (!ticket.cancellationAcknowledged && ticket.stage === filter))
      && (!category || ticket.items.some((item) => item.category === ticketCategoryByMenuCategory[category])),
    );

    // Only the "All" tab needs reordering: unfinished orders first, fully served ones last.
    if (filter !== 'All') return filtered;

    // 0 = cancelled and not yet acknowledged (needs attention), 1 = still has items to cook/serve, 2 = done
    const rank = (ticket: KitchenTicket): number => {
      const activeItems = ticket.items.filter((item) => item.quantity > 0);
      const cancelled = ticket.isVoided || activeItems.length === 0;
      if (cancelled) return ticket.cancellationAcknowledged ? 2 : 0;
      return activeItems.every((item) => item.status === 'Served') ? 2 : 1;
    };

    return [...filtered].sort((a, b) => {
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      // Waiting orders: oldest first (FCFS). Finished orders: most recent first.
      return rank(a) === 2
        ? b.submittedAt.getTime() - a.submittedAt.getTime()
        : a.submittedAt.getTime() - b.submittedAt.getTime();
    });
  });

  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    const clockInterval = window.setInterval(() => this.clock.set(new Date()), 1000);
    this.destroyRef.onDestroy(() => window.clearInterval(clockInterval));
  }

  setFilter(filter: (typeof this.filters)[number]): void {
    this.activeFilter.set(filter);
  }

  toggleCategoryFilter(): void {
    this.categoryFilterOpen.update((isOpen) => !isOpen);
  }

  setCategoryFilter(category: MenuCategory | null): void {
    this.activeCategory.set(category);
    this.categoryFilterOpen.set(false);
  }

  menuCategoryIcon(category: MenuCategory): string {
    return categoryIcons[category];
  }

  categoryIcon(category: TicketCategory): string {
    const menuCategory = this.categories.find(
      (candidate) => ticketCategoryByMenuCategory[candidate] === category,
    );
    return menuCategory ? categoryIcons[menuCategory] : '';
  }

  groupedItems(ticket: KitchenTicket): { category: TicketCategory; items: KitchenTicket['items'] }[] {
    const activeCategory = this.activeCategory();
    const groups = new Map<TicketCategory, KitchenTicket['items']>();
    for (const item of ticket.items) {
      if (activeCategory && item.category !== ticketCategoryByMenuCategory[activeCategory]) continue;
      const items = groups.get(item.category) ?? [];
      items.push(item);
      groups.set(item.category, items);
    }
    return Array.from(groups, ([category, items]) => ({ category, items }));
  }

  trackByTicketId(_index: number, ticket: KitchenTicket): string {
    return ticket.id;
  }

    canAdvance(ticket: KitchenTicket): boolean {
    return !ticket.isVoided && ticket.items.some((item) => item.quantity > 0);
  }

  itemAction(status: TicketStage): string {
    if (status === 'Pending') return 'Prepare';
    if (status === 'Preparing') return 'Ready';
    if (status === 'Ready') return 'Serve';
    return 'Served ✓';
  }
}
