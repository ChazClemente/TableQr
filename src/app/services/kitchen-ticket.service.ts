import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import {
  KitchenTicket,
  KitchenTicketItem,
  TicketCategory,
  TicketSource,
  TicketStage,
} from '../core/models/ticket.model';
import { SupabaseService } from '../store/supabase.service';
import { InventoryStore } from '../store/inventory-store';

type TicketBase = Omit<KitchenTicket, 'fireInSeconds'>;

interface RefundItemRow {
  order_item_id: number;
  quantity: number;
}

interface PaymentRow {
  payment_id: number;
  payment_method: string;
  payment_status: string;
}

interface BillRow {
  bill_status: string;
  payment: PaymentRow[] | PaymentRow | null;
  refund: { refund_item: RefundItemRow[] | null }[] | null;
}

// E-wallet / QR methods: the kitchen should not see the order while the customer is still paying.
const ONLINE_METHODS = ['gcash', 'maya', 'qrph'];
const SETTLED_BILL_STATUSES = ['paid', 'partially_refunded', 'voided'];

const DEFAULT_BENCHMARK_MINUTES = 25;

const one = <T>(value: T | T[] | null | undefined): T | null =>
  Array.isArray(value) ? (value[0] ?? null) : (value ?? null);

const toUiStage = (dbStage: string): TicketStage =>
  dbStage === 'preparing' ? 'Preparing'
  : dbStage === 'ready' ? 'Ready'
  : dbStage === 'served' ? 'Served'
  : 'Pending';

const toDbStage: Record<TicketStage, string> = {
  Pending: 'pending',
  Preparing: 'preparing',
  Ready: 'ready',
  Served: 'served',
};

const nextStageOf: Record<TicketStage, TicketStage | null> = {
  Pending: 'Preparing',
  Preparing: 'Ready',
  Ready: 'Served',
  Served: null,
};

@Injectable({ providedIn: 'root' })
export class KitchenTicketService {
  private readonly destroyRef = inject(DestroyRef);
  private readonly db = inject(SupabaseService).client;
  private readonly inventory = inject(InventoryStore);
  private readonly ticketsState = signal<TicketBase[]>([]);
  private readonly nowMs = signal(Date.now());
  private reloadTimer: number | undefined;
  private loadVersion = 0;

  readonly tickets = computed<KitchenTicket[]>(() => {
    const now = this.nowMs();

    return [...this.ticketsState()]
      .sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime())
      .map((ticket) => ({
        ...ticket,
        fireInSeconds:
          ticket.stage === 'Pending' || ticket.stage === 'Preparing'
            ? Math.max(
                0,
                Math.floor(
                  (ticket.submittedAt.getTime() + ticket.benchmarkMinutes * 60_000 - now) / 1000,
                ),
              )
            : 0,
      }));
  });

  readonly counts = computed(() => {
    const tickets = this.ticketsState();

    return {
      all: tickets.length,
      Pending: tickets.filter((t) => t.stage === 'Pending').length,
      Preparing: tickets.filter((t) => t.stage === 'Preparing').length,
      Ready: tickets.filter((t) => t.stage === 'Ready').length,
      Served: tickets.filter((t) => t.stage === 'Served').length,
    };
  });

  constructor() {
    const clock = window.setInterval(() => this.nowMs.set(Date.now()), 1000);

    const channel = this.db.channel('kds-live');
    for (const table of ['ticket', 'ticket_item', 'stage_transition', 'bill', 'payment']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, () =>
        this.scheduleReload(),
      );
    }

    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') this.scheduleReload();
    });

    this.destroyRef.onDestroy(() => {
      this.loadVersion++;
      window.clearInterval(clock);
      window.clearTimeout(this.reloadTimer);
      void this.db.removeChannel(channel);
    });

    void this.load();
  }

  private scheduleReload(): void {
    window.clearTimeout(this.reloadTimer);
    this.reloadTimer = window.setTimeout(() => void this.load(), 300);
  }

  private async load(): Promise<void> {
    const loadVersion = ++this.loadVersion;
    const since = new Date(Date.now() - 12 * 3_600_000).toISOString();

    const [benchmarks, tickets] = await Promise.all([
      this.db.from('category_benchmark').select('category_name, benchmark_max_minutes'),
      this.db
        .from('ticket')
        .select(`
          ticket_id,
          submission_timestamp,
          current_stage,
          orders (
            order_id,
            order_type,
            order_source,
            tables ( table_number ),
            bill (
  bill_status,
  payment ( payment_id, payment_method, payment_status ),
  refund ( refund_item ( order_item_id, quantity ) )
)
          ),
          ticket_item (
            order_item_id,
            quantity,
            menu ( menu_id, menu_name, menu_category )
          ),
          stage_transition ( changed_at )
        `)
        .gte('submission_timestamp', since),
    ]);

    // A newer reload may already have fetched the latest refund state.
    if (loadVersion !== this.loadVersion) return;

    if (tickets.error) {
      console.error('KDS load failed', tickets.error);
      return;
    }

    const benchmarkByCategory = new Map<string, number>(
      (benchmarks.data ?? []).map((b: any) => [b.category_name, b.benchmark_max_minutes]),
    );

    const mapped: TicketBase[] = (tickets.data ?? []).flatMap((row: any) => {
      const order = one<any>(row.orders);
      const billRelation: BillRow | BillRow[] | null | undefined = order?.bill;
      const bills = Array.isArray(billRelation)
        ? billRelation
        : billRelation ? [billRelation] : [];

      const isVoided = bills.some((bill) => bill.bill_status === 'voided');

      // Hold the ticket back until the bill is settled when:
      //  - the customer started an online payment (GCash/Maya/QR) that is still pending, or
      //  - it is a take-out order (pay first, then cook).
      // Dine-in orders paid by cash / at the counter still reach the kitchen right away.
      const isSettled = bills.some((bill) => SETTLED_BILL_STATUSES.includes(bill.bill_status));
      const payments: PaymentRow[] = bills.flatMap((bill) =>
        Array.isArray(bill.payment) ? bill.payment : bill.payment ? [bill.payment] : [],
      );
      const waitingOnlinePayment = payments.some(
        (pay) => ONLINE_METHODS.includes(pay.payment_method) && pay.payment_status === 'pending',
      );
      if (!isSettled) return [];

      const refundedByOrderItem = new Map<number, number>();

      for (const bill of bills) {
        for (const refund of bill.refund ?? []) {
          for (const item of refund.refund_item ?? []) {
            const previous = refundedByOrderItem.get(item.order_item_id) ?? 0;
            refundedByOrderItem.set(item.order_item_id, previous + item.quantity);
          }
        }
      }

      const table = one<any>(order?.tables);
const tableNumber = String(table?.table_number ?? '')
  .trim()
  .replace(/^table\s+/i, '')
  .trim();
const isTakeOut = /take/i.test(order?.order_type ?? '');
const receiptNo = bills
  .flatMap((bill) => Array.isArray(bill.payment) ? bill.payment : bill.payment ? [bill.payment] : [])
  .find((pay) => pay.payment_status === 'completed' || pay.payment_status === 'verified')
  ?.payment_id;

const submittedAt = new Date(row.submission_timestamp);
      const items: KitchenTicketItem[] = [];
      let benchmark = 0;

      

      for (const ti of row.ticket_item ?? []) {
        const originalQuantity: number = ti.quantity;
        const refunded = refundedByOrderItem.get(ti.order_item_id) ?? 0;
        const refundedQuantity = Math.min(originalQuantity, Math.max(0, refunded));
        const remaining = isVoided ? 0 : originalQuantity - refundedQuantity;

        const menu = one<any>(ti.menu);
        const category: string = menu?.menu_category ?? '';

        if (remaining > 0) {
          benchmark = Math.max(benchmark, benchmarkByCategory.get(category) ?? 0);
        }

        items.push({
          name: menu?.menu_name ?? 'Unknown item',
          quantity: remaining,
          originalQuantity,
          refundedQuantity,
          category: category.toUpperCase() as TicketCategory,
          menuItemId: menu?.menu_id != null ? String(menu.menu_id) : undefined,
        });
      }

      

      if (items.length === 0 && !isVoided) return [];

      const changes: number[] = (row.stage_transition ?? []).map((s: any) =>
        new Date(s.changed_at).getTime(),
      );
      const stageChangedAt = new Date(Math.max(submittedAt.getTime(), ...changes));

      const source: TicketSource =
        order?.order_source === 'pos' || /pos|counter|walk|take/i.test(order?.order_type ?? '')
          ? 'POS'
          : 'QR';

      return [{
        id: `TKT-${String(row.ticket_id).padStart(3, '0')}`,
        source,
        location: isTakeOut
  ? `Take-Out #${receiptNo ?? order?.order_id}`
  : tableNumber ? `Table ${tableNumber}` : 'Counter',
        submittedAt,
        stage: toUiStage(row.current_stage),
        stageChangedAt,
        benchmarkMinutes: benchmark || DEFAULT_BENCHMARK_MINUTES,
        isVoided,
        items,
      }];
    });

    this.ticketsState.set(mapped);
  }

  async advanceStage(ticketId: string): Promise<void> {
    const ticket = this.ticketsState().find((t) => t.id === ticketId);
    if (!ticket || ticket.isVoided || !ticket.items.some((item) => item.quantity > 0)) {
      return;
    }

    const next = nextStageOf[ticket.stage];
    if (!next) return;

    const dbId = Number(ticketId.replace('TKT-', ''));
    const changedAt = new Date();

    this.ticketsState.update((list) =>
      list.map((t) => (t.id === ticketId ? { ...t, stage: next, stageChangedAt: changedAt } : t)),
    );

    const [update, log] = await Promise.all([
      this.db.from('ticket').update({ current_stage: toDbStage[next] }).eq('ticket_id', dbId),
      this.db.from('stage_transition').insert({
        ticket_id: dbId,
        stage: toDbStage[next],
        changed_at: changedAt.toISOString(),
      }),
    ]);

    if (update.error || log.error) {
      console.error('Stage update failed', update.error ?? log.error);
      void this.load();
      return;
    }

    // POS inventory is deducted at the cashier. QR inventory is deducted when preparation starts.
    if (next === 'Preparing' && ticket.source === 'QR') {
      this.inventory.deductStockForBill(
        ticketId,
        ticket.items
          .filter((item) => item.menuItemId && item.quantity > 0)
          .map((item) => ({ menuItemId: item.menuItemId as string, quantity: item.quantity })),
      );
    }
  }

  elapsedMinutes(ticket: KitchenTicket): number {
    return Math.max(0, Math.floor((this.nowMs() - ticket.submittedAt.getTime()) / 60_000));
  }

  progressPercent(ticket: KitchenTicket): number {
    return Math.min(100, (this.elapsedMinutes(ticket) / ticket.benchmarkMinutes) * 100);
  }

  isOverBenchmark(ticket: KitchenTicket): boolean {
    return this.elapsedMinutes(ticket) >= ticket.benchmarkMinutes;
  }

  formatCountdown(totalSeconds: number): string {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  }

  formatClockTime(date: Date): string {
    return date.toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit' });
  }
}