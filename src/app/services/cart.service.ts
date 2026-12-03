import { Injectable, computed,effect, inject, signal } from '@angular/core';
import { MenuItem, type Category } from '../data/menu';
import { OrderService, type DbLatestOrder } from './order.service';
import { supabase } from './supabase';


export interface CartItem {
  item: MenuItem;
  qty: number;
}

export interface PlacedOrder {
  tableId: string;
  items: CartItem[];
  placedAt: Date;
}

export type OrderStatus = 'pending' | 'confirmed' | 'preparing' | 'ready' | 'served';

export interface Order {
  id: string;
  orderId?: number; // totoong order_id sa database
  tableId: string;
  items: CartItem[];
  total: number; // includes the 5% service charge
  status: OrderStatus;
  placedAt: Date;
}

const STATUSES: OrderStatus[] = ['pending', 'confirmed', 'preparing', 'ready', 'served'];
const POLL_MS = 4000;

@Injectable({ providedIn: 'root' })
export class CartService {
  private orders = inject(OrderService);
  private timer: ReturnType<typeof setInterval> | null = null;
  private trackedTable: string | null = null;
  private cartTable = signal<string | null>(null);
  items = signal<CartItem[]>([]);
  count = computed(() => this.items().reduce((sum, c) => sum + c.qty, 0));
  total = computed(() => this.items().reduce((sum, c) => sum + c.qty * c.item.price, 0));

  lastOrder = signal<PlacedOrder | null>(null);
  order = signal<Order | null>(null);
  constructor() {
  // auto-save the unsubmitted cart whenever it changes
  effect(() => {
    const t = this.cartTable();
    const items = this.items();
    if (!t) return;
    try { sessionStorage.setItem(`orderqr_cart_${t}`, JSON.stringify(items)); } catch {}
  });
}
/** Status derived from the kitchen tickets (same rule as the Order Status page). */
private async ticketStatus(orderId: number): Promise<OrderStatus | null> {
  const { data, error } = await supabase
    .from('ticket')
    .select('current_stage')
    .eq('order_id', orderId);
  if (error || !data?.length) return null;

  const rank = ['pending', 'preparing', 'ready', 'served'];
  const slowest = data
    .map((t: any) => t.current_stage as string)
    .sort((a, b) => rank.indexOf(a) - rank.indexOf(b))[0];

  const map: Record<string, OrderStatus> = {
    pending: 'confirmed',
    preparing: 'preparing',
    ready: 'ready',
    served: 'served',
  };
  return map[slowest] ?? null;
}
  addToCart(item: MenuItem) {
    this.items.update(list => {
      const existing = list.find(c => c.item.id === item.id);
      return existing
        ? list.map(c => (c.item.id === item.id ? { ...c, qty: c.qty + 1 } : c))
        : [...list, { item, qty: 1 }];
    });
  }

  updateQty(itemId: string, qty: number) {
    if (qty <= 0) {
      this.removeFromCart(itemId);
      return;
    }
    this.items.update(list => list.map(c => (c.item.id === itemId ? { ...c, qty } : c)));
  }

  removeFromCart(itemId: string) {
    this.items.update(list => list.filter(c => c.item.id !== itemId));
  }

  clear() {
    this.items.set([]);
  }

  restoring = signal(false);

async restore(tableId: string): Promise<void> {
  if (this.cartTable() && this.cartTable() !== tableId) {
    this.stopTracking();
    this.items.set([]);
    this.order.set(null);
  }

  this.restoring.set(true);
  try {
    // 1) cart that was not yet submitted
    try {
      const raw = sessionStorage.getItem(`orderqr_cart_${tableId}`);
      if (raw && !this.items().length) this.items.set(JSON.parse(raw));
    } catch {}
    this.cartTable.set(tableId);

    // 2) the order already placed, from the database
    try {
      await this.loadLatest(tableId);
      if (this.order() && this.order()!.status !== 'served') this.startTracking(tableId);
    } catch {}
  } finally {
    this.restoring.set(false);
  }
}

  /** Throws an Error on failure. The cart is kept when it fails. */
  async submitOrder(tableId: string): Promise<void> {
    const items = this.items();
    if (!items.length) return;

    const placed = await this.orders.place(
      tableId,
      items.map(c => ({ menuId: Number(c.item.id), quantity: c.qty })),
    );

    const placedAt = new Date();
    this.lastOrder.set({ tableId, items, placedAt });
    this.order.set({
      id: placed.code,
      orderId: placed.orderId,
      tableId,
      items,
      total: placed.total,
      status: 'pending',
      placedAt,
    });

    this.clear();
    this.startTracking(tableId);
  }
  updateOrderStatus(status: OrderStatus) {
  this.order.update(o => (o ? { ...o, status } : o));
}

  getOrder() {
    return this.order();
  }

  setStatus(status: OrderStatus) {
    this.order.update(o => (o ? { ...o, status } : o));
  }

  /** Fetch the latest order from the database (for refresh and polling). */
async loadLatest(tableId: string): Promise<void> {
  const db = await this.orders.latest(tableId);
  if (!db) {
    this.order.set(null);   // walang order sa session na ito, huwag magpakita ng luma
    return;
  }
  const fromTickets = await this.ticketStatus(db.orderId);
  this.applyDb(tableId, db, fromTickets);
}

  /** Start polling. Safe to call repeatedly. */
  startTracking(tableId: string) {
    if (this.timer && this.trackedTable === tableId) return;
    this.stopTracking();
    this.trackedTable = tableId;

    const tick = async () => {
      try {
        await this.loadLatest(tableId);
        if (this.order()?.status === 'served') this.stopTracking();
      } catch {
        // temporary network error: retry on the next tick
      }
    };

    tick();
    this.timer = setInterval(tick, POLL_MS);
  }

  stopTracking() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.trackedTable = null;
  }

private applyDb(tableId: string, db: DbLatestOrder, fromTickets: OrderStatus | null) {
  const prev = this.order();
  const sameOrder = !!prev && prev.orderId === db.orderId;

  const dbStatus = (STATUSES as string[]).includes(db.status)
    ? (db.status as OrderStatus)
    : 'pending';
  // tickets win; if there are none yet, keep what we already show instead of resetting it
  const status = fromTickets ?? (sameOrder ? prev!.status : dbStatus);


    const items: CartItem[] = db.items.map(i => ({
      qty: i.quantity,
      item: {
        id: String(i.menuId),
        name: i.name,
        description: i.description ?? '',
        price: i.price,
        category: i.category as Category,
        available: i.available,
        image: i.image ?? '',
      },
    }));

     this.order.set({
    id: db.code,
    orderId: db.orderId,
    tableId,
    items,
    total: db.total,
    status,
    placedAt: sameOrder ? prev!.placedAt : new Date(),
  });
}
/** Kalimutan lahat ng tungkol sa nakaraang customer (bagong session). */
reset(tableId?: string) {
  this.stopTracking();
  this.items.set([]);
  this.order.set(null);
  this.lastOrder.set(null);
  this.cartTable.set(null);
  try {
    if (tableId) sessionStorage.removeItem(`orderqr_cart_${tableId}`);
  } catch {}
}
}