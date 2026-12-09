import { Component, computed, inject } from '@angular/core';
import { KitchenTicket, KitchenTicketItem } from '../../../core/models/ticket.model';
import { KitchenTicketService } from '../../../services/kitchen-ticket.service';

/** Max cards per column so the board always fits the monitor without scrolling. */
const MAX_PER_COLUMN = 8;

/**
 * Display-only board for a monitor: "Now Preparing" on the left,
 * "Now Serving" (ready to serve) on the right. No buttons, no interaction.
 */
@Component({
  selector: 'app-waiter-view',
  templateUrl: './waiter-view.html',
  styles: [`
    @keyframes ready-pulse {
      0%, 100% { box-shadow: 0 0 0 0 rgba(74, 124, 89, 0.55); }
      50%      { box-shadow: 0 0 0 14px rgba(74, 124, 89, 0); }
    }
    .ready-card { animation: ready-pulse 2.2s ease-in-out infinite; }
    :host { cursor: none; user-select: none; }
  `],
})
export class WaiterView {
  readonly ticketService = inject(KitchenTicketService);

  /** Tickets that are not cancelled/voided and still have items. */
  private readonly live = computed(() =>
    this.ticketService
      .tickets()
      .filter((t) => !t.isVoided && !t.cancellationAcknowledged && this.activeItems(t).length > 0),
  );

  private readonly preparingAll = computed(() =>
    this.live().filter((t) => this.activeItems(t).some((i) => i.status === 'Pending' || i.status === 'Preparing')),
  );
  private readonly servingAll = computed(() =>
    this.live().filter((t) => this.activeItems(t).some((i) => i.status === 'Ready')),
  );

  readonly preparing = computed(() => this.preparingAll().slice(0, MAX_PER_COLUMN));
  readonly serving = computed(() => this.servingAll().slice(0, MAX_PER_COLUMN));
  readonly preparingMore = computed(() => Math.max(0, this.preparingAll().length - MAX_PER_COLUMN));
  readonly servingMore = computed(() => Math.max(0, this.servingAll().length - MAX_PER_COLUMN));

  activeItems(ticket: KitchenTicket): KitchenTicketItem[] {
    return ticket.items.filter((i) => i.quantity > 0);
  }

  readyItems(ticket: KitchenTicket): KitchenTicketItem[] {
    return this.activeItems(ticket).filter((i) => i.status === 'Ready');
  }

  /** Number of items of this ticket still being made. */
  inKitchenCount(ticket: KitchenTicket): number {
    return this.activeItems(ticket)
      .filter((i) => i.status === 'Pending' || i.status === 'Preparing')
      .reduce((n, i) => n + i.quantity, 0);
  }
}