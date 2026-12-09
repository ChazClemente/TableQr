import { Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { KitchenTicket, KitchenTicketItem } from '../../../core/models/ticket.model';
import { KitchenTicketService } from '../../../services/kitchen-ticket.service';
import { SupabaseService } from '../../../store/supabase.service';

type Tab = 'ready' | 'kitchen' | 'served';

/** View-only screen for waiters: what is ready to serve, what is still in the kitchen. */
@Component({
  selector: 'app-waiter-view',
  templateUrl: './waiter-view.html',
})
export class WaiterView {
  private readonly router = inject(Router);
  private readonly supabase = inject(SupabaseService);
  readonly ticketService = inject(KitchenTicketService);

  readonly tab = signal<Tab>('ready');

  /** Tickets that are not cancelled/voided and still have items. */
  private readonly live = computed(() =>
    this.ticketService
      .tickets()
      .filter((t) => !t.isVoided && !t.cancellationAcknowledged && this.activeItems(t).length > 0),
  );

  readonly readyTickets = computed(() =>
    this.live().filter((t) => this.activeItems(t).some((i) => i.status === 'Ready')),
  );
  readonly kitchenTickets = computed(() =>
    this.live().filter((t) => this.activeItems(t).some((i) => i.status === 'Pending' || i.status === 'Preparing')),
  );
  readonly servedTickets = computed(() =>
    [...this.live()]
      .filter((t) => this.activeItems(t).every((i) => i.status === 'Served'))
      .reverse(),
  );

  readonly visible = computed(() => {
    switch (this.tab()) {
      case 'ready': return this.readyTickets();
      case 'kitchen': return this.kitchenTickets();
      default: return this.servedTickets();
    }
  });

  readonly readyItemCount = computed(() =>
    this.readyTickets().reduce((n, t) => n + this.activeItems(t).filter((i) => i.status === 'Ready').length, 0),
  );

  readonly stageStyle: Record<string, { bg: string; text: string; border: string }> = {
    Pending:   { bg: '#F4ECD8', text: '#9B7B5A', border: '#C4A882' },
    Preparing: { bg: '#D4A84318', text: '#8B6914', border: '#D4A84360' },
    Ready:     { bg: '#4A7C5918', text: '#2F6B45', border: '#4A7C5970' },
    Served:    { bg: '#FFF8EE', text: '#B89B78', border: '#E8D5B0' },
  };

  setTab(tab: Tab) { this.tab.set(tab); }

  activeItems(ticket: KitchenTicket): KitchenTicketItem[] {
    return ticket.items.filter((i) => i.quantity > 0);
  }

  /** In the Ready tab the items to serve come first. */
  sortedItems(ticket: KitchenTicket): KitchenTicketItem[] {
    const rank: Record<string, number> = { Ready: 0, Preparing: 1, Pending: 2, Served: 3 };
    return [...this.activeItems(ticket)].sort((a, b) => rank[a.status] - rank[b.status]);
  }

  async logout() {
    try {
      await this.supabase.signOut();
    } catch (e) {
      console.error('Sign out failed:', e);
    }
    await this.router.navigate(['/login']);
  }
}