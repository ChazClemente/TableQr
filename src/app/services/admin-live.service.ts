import { Injectable, inject, signal } from '@angular/core';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { SupabaseService } from '../store/supabase.service';
import { InventoryStore, stockStatus, type StockStatus } from '../store/inventory-store';
import { NotificationStore } from '../store/notification-store';

const PAID_STATUSES = new Set(['completed', 'verified', 'paid']);

function peso(n: number): string {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 }).format(n);
}

/**
 * One realtime connection for the admin portal.
 * - bumps `tick` (debounced) so dashboards can refresh themselves
 * - pushes notifications for payments, refunds, voids, stock changes, menu availability and audit events
 * Needs Supabase Realtime enabled on the tables below (see the realtime migration).
 */
@Injectable({ providedIn: 'root' })
export class AdminLiveService {
  private db = inject(SupabaseService).client;
  private inventory = inject(InventoryStore);
  private notify = inject(NotificationStore);

  /** Increases every time something relevant changed in the database. */
  readonly tick = signal(0);
  readonly connected = signal(false);

  private channel: RealtimeChannel | null = null;
  private tickTimer = 0;
  private stockTimer = 0;
  private stockSnapshot = new Map<string, StockStatus>();
  private menuSnapshot = new Map<number, { name: string; status: string }>();
  private seenPayments = new Set<string>();

  async start(): Promise<void> {
    if (this.channel) return;

    const ch = this.db.channel('admin-live');
    this.channel = ch;

    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'payment' }, (p: any) => {
      void this.onPayment(p.new);
      this.bump();
    });
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'refund' }, (p: any) => {
      this.onRefund(p.new);
      this.bump();
    });
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orders' }, (p: any) => {
      this.onOrderCreated(p.new);
      this.bump();
    });
    ch.on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'orders' }, (p: any) => {
      this.onOrderRemoved(p.old);
      this.bump();
    });
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'audit_log' }, (p: any) => {
      this.onAudit(p.new);
      this.bump();
    });
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'qr_session_request' }, (p: any) => {
      this.onQrRequest(p.new);
    });
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'menu' }, (p: any) => {
      if (p.eventType === 'UPDATE') this.onMenuUpdate(p.new);
      this.bump();
    });
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'ingredients' }, () => {
      this.queueStockCheck();
    });
    for (const table of ['bill', 'profiles']) {
      ch.on('postgres_changes', { event: '*', schema: 'public', table }, () => this.bump());
    }

    ch.subscribe(status => this.connected.set(status === 'SUBSCRIBED'));

    await Promise.all([this.checkStock(true), this.loadMenuSnapshot()]);
  }

  stop(): void {
    if (this.channel) {
      void this.db.removeChannel(this.channel);
      this.channel = null;
    }
    window.clearTimeout(this.tickTimer);
    window.clearTimeout(this.stockTimer);
    this.stockSnapshot.clear();
    this.menuSnapshot.clear();
    this.seenPayments.clear();
    this.connected.set(false);
    this.notify.clearAll();
  }

  private bump(): void {
    window.clearTimeout(this.tickTimer);
    this.tickTimer = window.setTimeout(() => this.tick.update(v => v + 1), 400);
  }

  // ─── Payments ──────────────────────────────────────────────────────────────

  private async onPayment(row: any): Promise<void> {
    if (!row || !PAID_STATUSES.has(String(row.payment_status).toLowerCase())) return;
    // Old rows being touched again should not look like a new payment.
    if (row.paid_at && Date.now() - new Date(row.paid_at).getTime() > 120_000) return;

    const key = String(row.payment_id ?? row.bill_id);
    if (this.seenPayments.has(key)) return;
    this.seenPayments.add(key);

    let total = NaN;
    let orderId: number | string | null = null;
    try {
      const { data } = await this.db.from('bill').select('total_amount, order_id').eq('bill_id', row.bill_id).maybeSingle();
      total = Number(data?.total_amount);
      orderId = data?.order_id ?? null;
    } catch { /* the amount is a nice-to-have */ }

    const method = String(row.payment_method ?? '').toLowerCase() === 'cash' ? 'cash' : 'QR';
    const amount = Number.isFinite(total) ? `${peso(total)} ` : '';
    const order = orderId !== null ? ` · Order #${orderId}` : '';
    this.notify.show(`Payment received: ${amount}via ${method}${order}`, 'success', { link: '/admin/analytics', key: `pay-${key}` });
  }

  private onRefund(row: any): void {
    if (!row) return;
    const raw = Number(row.amount ?? row.refund_amount ?? row.total_amount);
    const amount = Number.isFinite(raw) && raw > 0 ? ` · ${peso(raw)}` : '';
    const bill = row.bill_id ? ` · Bill #${row.bill_id}` : '';
    this.notify.show(`Refund processed${amount}${bill}`, 'warning', { link: '/admin/audit', key: `refund-${row.refund_id ?? row.bill_id}` });
  }

  // ─── Orders ────────────────────────────────────────────────────────────────

  private onOrderCreated(row: any): void {
    if (!row) return;
    const kind = String(row.order_type ?? '').toLowerCase() === 'take-out' ? 'take-out' : 'dine-in';
    this.notify.show(`New ${kind} order #${row.order_id}`, 'info', { key: `order-${row.order_id}` });
  }

  private onOrderRemoved(old: any): void {
    if (!old?.order_id) return;
    this.notify.show(`Order #${old.order_id} was voided before payment`, 'warning', { link: '/admin/audit', key: `void-${old.order_id}` });
  }

  // ─── Audit + QR ────────────────────────────────────────────────────────────

  private onAudit(row: any): void {
    if (!row || (row.severity !== 'warn' && row.severity !== 'critical')) return;
    this.notify.show(String(row.summary ?? 'Audit event'), row.severity === 'critical' ? 'critical' : 'warning', {
      link: '/admin/audit',
      key: `audit-${row.id}`,
    });
  }

  private onQrRequest(row: any): void {
    if (!row || row.handled) return;
    this.notify.show(`Table ${row.table_id} is asking for a new QR session`, 'warning', { link: '/admin/qr', key: `qr-${row.request_id}` });
  }

  // ─── Menu availability ─────────────────────────────────────────────────────

  private async loadMenuSnapshot(): Promise<void> {
    const { data } = await this.db.from('menu').select('menu_id, menu_name, stock_status');
    for (const m of (data ?? []) as any[]) {
      this.menuSnapshot.set(m.menu_id, { name: m.menu_name, status: m.stock_status });
    }
  }

  private onMenuUpdate(row: any): void {
    if (!row?.menu_id) return;
    const prev = this.menuSnapshot.get(row.menu_id);
    const next = { name: String(row.menu_name ?? prev?.name ?? `Item #${row.menu_id}`), status: String(row.stock_status ?? '') };
    this.menuSnapshot.set(row.menu_id, next);
    if (!prev || prev.status === next.status) return;

    if (next.status === 'out_of_stock') {
      this.notify.show(`${next.name} is now out of stock`, 'warning', { link: '/admin/menu', key: `out-${row.menu_id}` });
    } else if (prev.status === 'out_of_stock' && next.status === 'available') {
      this.notify.show(`${next.name} is available again`, 'success', { link: '/admin/menu', key: `back-${row.menu_id}` });
    }
  }

  // ─── Inventory ─────────────────────────────────────────────────────────────

  private queueStockCheck(): void {
    window.clearTimeout(this.stockTimer);
    this.stockTimer = window.setTimeout(() => void this.checkStock(false), 700);
  }

  private async checkStock(initial: boolean): Promise<void> {
    await this.inventory.loadIngredients();
    const list = this.inventory.ingredients();
    let critical = 0;
    let low = 0;

    for (const ing of list) {
      const status = stockStatus(ing);
      const prev = this.stockSnapshot.get(ing.id);
      this.stockSnapshot.set(ing.id, status);
      if (status === 'Critical') critical++;
      if (status === 'Low') low++;

      if (initial || !prev || prev === status) continue;
      if (status === 'Critical') {
        this.notify.show(`${ing.name} is critically low (${ing.currentStock} ${ing.uom} left)`, 'critical', { link: '/inventory/stock', key: `stock-${ing.id}-c` });
      } else if (status === 'Low' && prev === 'Good') {
        this.notify.show(`${ing.name} is running low (${ing.currentStock} ${ing.uom} left)`, 'warning', { link: '/inventory/stock', key: `stock-${ing.id}-l` });
      } else if (status === 'Good') {
        this.notify.show(`${ing.name} was restocked`, 'success', { link: '/inventory/stock', key: `stock-${ing.id}-g` });
      }
    }

    if (initial && critical + low > 0) {
      this.notify.show(
        `${critical} critical · ${low} low-stock ingredient${critical + low === 1 ? '' : 's'} need attention`,
        critical > 0 ? 'critical' : 'warning',
        { link: '/inventory/stock', key: 'stock-summary' },
      );
    }
    this.bump();
  }
}
