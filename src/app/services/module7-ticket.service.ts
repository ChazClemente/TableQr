import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import {
  Module7ActiveTicket,
  Module7CategoryBenchmark,
  Module7ComplianceLog,
  Module7FireRecommendation,
  Module7TicketItem,
} from '../core/models/module7-ticket.model';
import { SupabaseService } from '../store/supabase.service';

interface RefundItemRow {
  order_item_id: number;
  quantity: number;
}

interface BillRow {
  bill_status: string;
  refund: { refund_item: RefundItemRow[] | null }[] | null;
}

const DEFAULT_PREP_MINUTES = 15;
const FOLLOW_TOLERANCE_MINUTES = 5;
const MIN_LEARNED_SAMPLES = 10; // kulang pa ang data kapag mas mababa dito, benchmark muna
const SETTLED_BILL_STATUSES = ['paid', 'partially_refunded', 'voided'];
const NON_COOKED_CATEGORIES = new Set(['BEVERAGES', 'INUMIN']);
const MAX_TICKET_AGE_MINUTES = 120;

const one = <T>(value: T | T[] | null | undefined): T | null =>
  Array.isArray(value) ? (value[0] ?? null) : (value ?? null);

const ticketLabel = (id: number): string =>
  `TKT-${String(id).padStart(3, '0')}`;

@Injectable({ providedIn: 'root' })
export class Module7TicketService {
  private readonly destroyRef = inject(DestroyRef);
  private readonly db = inject(SupabaseService).client;

  private readonly timeState = signal(Date.now());
  private readonly selectedTicketIdState = signal('');
  private readonly recalculationCountState = signal(1);
  private readonly lastCalculatedState = signal(new Date());
  private readonly startedItemsState = signal<
    Record<string, { actualStartAt: Date; followed: boolean }>
  >({});
  private readonly complianceLogState = signal<Module7ComplianceLog[]>([]);
  private readonly benchmarksState = signal<Module7CategoryBenchmark[]>([]);
  private readonly learnedState = signal<Record<number, { minutes: number; samples: number }>>({});

  /** Prep time ng isang ulam: learned (galing sa totoong luto) kung sapat ang samples, kung hindi ay benchmark. */
  private prepFor(item: Module7TicketItem) {
    const bm = this.benchmarksState().find((b) => b.category === item.category)?.prepMinutes;
    const benchmark = bm ?? DEFAULT_PREP_MINUTES;
    const learned = item.menuId != null ? this.learnedState()[item.menuId] : undefined;
    if (learned && learned.samples >= MIN_LEARNED_SAMPLES) {
      return { minutes: learned.minutes, source: 'learned' as const, samples: learned.samples, benchmark };
    }
    return {
      minutes: benchmark,
      source: (bm != null ? 'benchmark' : 'default') as 'benchmark' | 'default',
      samples: learned?.samples ?? 0,
      benchmark,
    };
  }
  private readonly rawTicketsState = signal<Module7ActiveTicket[]>([]);
  private reloadTimer: number | undefined;
  private loadVersion = 0;

  private readonly recentTickets = computed(() => {
    const now = this.timeState();
    return this.rawTicketsState().filter(
      (ticket) => now - ticket.receivedAt.getTime() <= MAX_TICKET_AGE_MINUTES * 60_000,
    );
  });

  get benchmarks(): Module7CategoryBenchmark[] {
    return this.benchmarksState();
  }

  private readonly cookingByTicket = computed(() => {
    const started = this.startedItemsState();
    const cookingByTicket = new Map<string, number>();

    for (const ticket of this.recentTickets()) {
      const cookingItems = ticket.items.filter(
        (item) => item.quantity > 0 && started[`${ticket.id}:${item.id}`],
      );
      cookingByTicket.set(ticket.id, cookingItems.length);
    }

    return cookingByTicket;
  });

  readonly stationLoad = computed(() => {
    let total = 0;
    for (const count of this.cookingByTicket().values()) {
      total += count;
    }
    return total;
  });

  readonly activeTickets = computed<Module7ActiveTicket[]>(() => {
    const cooking = this.cookingByTicket();
    const total = this.stationLoad();

    return this.recentTickets()
      .map((ticket) => {
        const remainingItems = ticket.items.filter((item) => item.quantity > 0);
        if (remainingItems.length === 0) return ticket;

        const longest = Math.max(
          0,
          ...remainingItems.map((item) => this.prepFor(item).minutes),
        );
        const otherLoad = total - (cooking.get(ticket.id) ?? 0);

        return {
          ...ticket,
          targetServeAt: new Date(
            ticket.receivedAt.getTime() + (longest + otherLoad) * 60_000,
          ),
        };
      })
      .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
  });

  readonly selectedTicket = computed(() => {
    const tickets = this.activeTickets();
    return tickets.find((ticket) => ticket.id === this.selectedTicketIdState())
      ?? tickets[tickets.length - 1];
  });

  readonly recalculationCount = this.recalculationCountState.asReadonly();
  readonly lastCalculated = this.lastCalculatedState.asReadonly();

  readonly complianceLog = computed(() =>
    [...this.complianceLogState()].sort(
      (a, b) => b.recordedAt.getTime() - a.recordedAt.getTime(),
    ),
  );

  readonly recommendations = computed<Module7FireRecommendation[]>(() => {
    const ticket = this.selectedTicket();
    if (!ticket || ticket.isVoided) return [];

    const started = this.startedItemsState();

    const ranked = ticket.items
      .filter((item) => item.quantity > 0)
      .map((item) => {
        const prep = this.prepFor(item);
        const prepMinutes = prep.minutes;
        const start = started[`${ticket.id}:${item.id}`];

        return {
          ticketId: ticket.id,
          itemId: item.id,
          itemName: item.name,
          category: item.category,
          quantity: item.quantity,
          prepMinutes,
          prepSource: prep.source,
          benchmarkMinutes: prep.benchmark,
          samples: prep.samples,
          targetServeAt: ticket.targetServeAt,
          recommendedStartAt: new Date(
            ticket.targetServeAt.getTime() - prepMinutes * 60_000,
          ),
          actualStartAt: start?.actualStartAt,
          followed: start?.followed,
        };
      })
      .sort((a, b) => a.recommendedStartAt.getTime() - b.recommendedStartAt.getTime());

    return ranked.map((item, index) => ({ ...item, rank: index + 1 }));
  });

  readonly summary = computed(() => {
    const recommendations = this.recommendations();
    const logs = this.complianceLog();
    const followed = logs.filter((entry) => entry.followed).length;

    return {
      activeTickets: this.activeTickets().filter(
        (ticket) => !ticket.isVoided && ticket.items.some((item) => item.quantity > 0),
      ).length,
      recommendedItems: recommendations.length,
      startedItems: recommendations.filter((item) => item.actualStartAt).length,
      adoptionRate: logs.length ? Math.round((followed / logs.length) * 100) : null,
    };
  });

  constructor() {
    const timer = window.setInterval(() => this.timeState.set(Date.now()), 1000);

    const channel = this.db.channel('fire-time-live');
    for (const table of ['ticket', 'ticket_item', 'fire_time_recommendation', 'bill']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, () =>
        this.scheduleReload(),
      );
    }

    channel.subscribe((status, error) => {
      if (status === 'SUBSCRIBED') this.scheduleReload();
      if (error) console.error('Fire-time Realtime error', error);
    });

    this.destroyRef.onDestroy(() => {
      this.loadVersion++;
      window.clearInterval(timer);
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

    const [bm, tk, fr, ps] = await Promise.all([
      this.db.from('category_benchmark').select('category_name, benchmark_max_minutes'),
      this.db
        .from('ticket')
        .select(`
          ticket_id,
          submission_timestamp,
          current_stage,
          orders (
            tables ( table_number ),
            bill (
              bill_status,
              refund ( refund_item ( order_item_id, quantity ) )
            )
          ),
          ticket_item (
            ticket_item_id,
            order_item_id,
            menu_id,
            quantity,
            menu ( menu_name, menu_category )
          )
        `)
        .in('current_stage', ['pending', 'preparing']),
      this.db
        .from('fire_time_recommendation')
        .select(`
          recommendation_id,
          ticket_item_id,
          recommended_start_time,
          actual_start_time,
          followed,
          ticket_item ( ticket_id, menu ( menu_name ) )
        `)
        .not('actual_start_time', 'is', null)
        .order('actual_start_time', { ascending: false })
        .limit(100),
      this.db.from('item_prep_stats').select('menu_id, samples, median_min'),
    ]);

    if (loadVersion !== this.loadVersion) return;

    if (tk.error) {
      console.error('Fire-time load failed', tk.error);
      return;
    }

    if (bm.error) {
      console.error('Could not load prep benchmarks', bm.error);
    } else {
      this.benchmarksState.set(
        (bm.data ?? []).map((row: any) => ({
          category: String(row.category_name).toUpperCase(),
          prepMinutes: row.benchmark_max_minutes,
        })),
      );
    }

    if (ps.error) {
      console.error('Could not load learned prep times', ps.error); // benchmark lang muna
    } else {
      const learned: Record<number, { minutes: number; samples: number }> = {};
      for (const r of ps.data ?? []) {
        learned[Number((r as any).menu_id)] = {
          minutes: Number((r as any).median_min),
          samples: Number((r as any).samples),
        };
      }
      this.learnedState.set(learned);
    }

    this.rawTicketsState.set(
      (tk.data ?? []).flatMap((row: any): Module7ActiveTicket[] => {
        const order = one<any>(row.orders);
        const table = one<any>(order?.tables);
        const tableNumber = String(table?.table_number ?? '')
          .trim()
          .replace(/^(?:table\s+)+/i, '')
          .trim();

        const billRelation: BillRow | BillRow[] | null | undefined = order?.bill;
        const bills = Array.isArray(billRelation)
          ? billRelation
          : billRelation ? [billRelation] : [];

        const isVoided = bills.some((bill) => bill.bill_status === 'voided');
        const isSettled = bills.some((bill) => SETTLED_BILL_STATUSES.includes(bill.bill_status));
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

        const items: Module7ActiveTicket['items'] = (row.ticket_item ?? []).flatMap(
          (ticketItem: any) => {
            const menu = one<any>(ticketItem.menu);
            const category = String(menu?.menu_category ?? '').toUpperCase();
            if (NON_COOKED_CATEGORIES.has(category)) return [];

            const originalQuantity: number = ticketItem.quantity;
            const refunded = refundedByOrderItem.get(ticketItem.order_item_id) ?? 0;
            const refundedQuantity = Math.min(originalQuantity, Math.max(0, refunded));

            return [{
              id: String(ticketItem.ticket_item_id),
              menuId: ticketItem.menu_id,
              name: menu?.menu_name ?? 'Unknown item',
              category,
              quantity: isVoided ? 0 : originalQuantity - refundedQuantity,
              originalQuantity,
              refundedQuantity,
            }];
          },
        );

        if (items.length === 0) return [];

        const receivedAt = new Date(row.submission_timestamp);

        return [{
          id: ticketLabel(row.ticket_id),
          location: tableNumber ? `Table ${tableNumber}` : 'Counter',
          receivedAt,
          targetServeAt: receivedAt,
          isVoided,
          items,
        }];
      }),
    );

    if (fr.error) {
      console.error('Could not load fire-time history', fr.error);
    } else {
      const started: Record<string, { actualStartAt: Date; followed: boolean }> = {};
      const logs: Module7ComplianceLog[] = [];

      for (const row of fr.data ?? []) {
        const ticketItem = one<any>((row as any).ticket_item);
        if (!ticketItem) continue;

        const ticketId = ticketLabel(ticketItem.ticket_id);
        const actualStartAt = new Date((row as any).actual_start_time);
        const followed = Boolean((row as any).followed);
        const key = `${ticketId}:${(row as any).ticket_item_id}`;

        started[key] ??= { actualStartAt, followed };

        logs.push({
          id: String((row as any).recommendation_id),
          ticketId,
          itemName: one<any>(ticketItem.menu)?.menu_name ?? 'Unknown item',
          recommendedStartAt: new Date((row as any).recommended_start_time),
          actualStartAt,
          followed,
          recordedAt: actualStartAt,
        });
      }

      this.startedItemsState.set(started);
      this.complianceLogState.set(logs);
    }

    this.recalculationCountState.update((count) => count + 1);
    this.lastCalculatedState.set(new Date());
  }

  selectTicket(ticketId: string): void {
    this.selectedTicketIdState.set(ticketId);
  }

  recalculate(): void {
    void this.load();
  }

  async recordStart(recommendation: Module7FireRecommendation): Promise<void> {
    const current = this.recommendations().find(
      (item) =>
        item.ticketId === recommendation.ticketId &&
        item.itemId === recommendation.itemId,
    );
    if (!current || current.actualStartAt) return;

    const key = `${current.ticketId}:${current.itemId}`;
    const actualStartAt = new Date();
    const followed =
    actualStartAt.getTime() - current.recommendedStartAt.getTime() <=
    FOLLOW_TOLERANCE_MINUTES * 60_000;
    const temporaryLogId = `${key}:${actualStartAt.getTime()}`;

    this.startedItemsState.update((items) => ({
      ...items,
      [key]: { actualStartAt, followed },
    }));

    this.complianceLogState.update((entries) => [
      {
        id: temporaryLogId,
        ticketId: current.ticketId,
        itemName: current.itemName,
        recommendedStartAt: current.recommendedStartAt,
        actualStartAt,
        followed,
        recordedAt: actualStartAt,
      },
      ...entries,
    ]);

    const { error } = await this.db.from('fire_time_recommendation').insert({
      ticket_item_id: Number(current.itemId),
      recommended_start_time: current.recommendedStartAt.toISOString(),
      actual_start_time: actualStartAt.toISOString(),
      followed,
    });

    if (error) {
      console.error('Could not save fire-time log', error);
      this.startedItemsState.update((items) => {
        if (items[key]?.actualStartAt !== actualStartAt) return items;
        const remaining = { ...items };
        delete remaining[key];
        return remaining;
      });
      this.complianceLogState.update((entries) =>
        entries.filter((entry) => entry.id !== temporaryLogId),
      );
      void this.load();
      return;
    }

    // The first recorded start moves a pending ticket to preparing.
    const { error: moveError } = await this.db.rpc('advance_ticket_item', {
      p_item: Number(current.itemId),
      p_from: 'pending',
    });
    if (moveError) console.error('Could not start the item', moveError);
  }

  remainingLabel(startAt: Date): string {
    const seconds = Math.floor((startAt.getTime() - this.timeState()) / 1000);
    if (seconds <= 0) return 'Start next';

    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return `In ${minutes}:${String(remainingSeconds).padStart(2, '0')}`;
  }

  formatTime(date: Date): string {
    return date.toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit' });
  }
}