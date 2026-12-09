import { Injectable } from '@angular/core';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { environment } from '../../environments/environment';
interface SupabaseRuntimeConfig {
  url: string;
  publishableKey: string;
}

export type StaffRole = 'admin' | 'cashier' | 'kitchen' | 'waiter';
export type AuditEventType =
  | 'staff_signed_in'
  | 'staff_signed_out'
  | 'staff_invited'
  | 'staff_profile_updated'
  | 'staff_role_changed'
  | 'staff_activated'
  | 'staff_deactivated'
  | 'price_change'
  | 'menu_add'
  | 'menu_delete'
  | 'bill_void'
  | 'discount_applied';
export type AuditSeverity = 'info' | 'warn' | 'critical';

export interface AuditEventRecord {
  id: string;
  eventType: AuditEventType;
  actorUserId: string | null;
  actorName: string;
  subjectUserId: string | null;
  subjectName: string | null;
  summary: string;
  details: Record<string, unknown>;
  severity: AuditSeverity;
  createdAt: Date;
}

export interface AuditFilters {
  severity?: AuditSeverity | 'all';
  eventType?: AuditEventType | 'all';
  actorUserId?: string | 'all';
  search?: string;
}

interface AuditLogRow {
  id: string;
  event_type: AuditEventType;
  actor_user_id: string | null;
  actor_name: string;
  subject_user_id: string | null;
  subject_name: string | null;
  summary: string;
  details: Record<string, unknown>;
  severity: AuditSeverity;
  created_at: string;
}
export interface PaymentAuditRecord {
  id: string;
  billId: number | null;
  method: string;
  channel: 'cashier' | 'qr';
  amount: number | null;
  paidAt: Date;
}

interface PaymentAuditRow {
  payment_id: number | string;
  bill_id: number | null;
  payment_method: string | null;
  paid_at: string;
  bill: { total_amount: number | string | null } | { total_amount: number | string | null }[] | null;
}

const PAID_PAYMENT_STATUSES = ['paid', 'completed', 'verified'];

export interface AuditLogPage {
  events: AuditEventRecord[];
  totalCount: number;
  counts: Record<AuditSeverity, number>;
}

export interface StaffInviteInput {
  email: string;
  displayName: string;
  username: string;
  role: StaffRole;
}

export interface InvitedStaffUser extends StaffInviteInput {
  id: string;
  isActive: boolean;
}

export interface StaffProfile {
  id: string;
  name: string;
  email: string;
  username: string;
  role: StaffRole;
  active: boolean;
  createdAt: Date;
  lastSignInAt?: Date | null;
  pending?: boolean;
}

export interface AnalyticsSampleOrder {
  id: number;
  createdAt: Date;
  total: number;
}

export interface AnalyticsSampleItem {
  orderId: number;
  menuItemId: number;
  name: string;
  category: string;
  quantity: number;
  revenue: number;
}

export interface AnalyticsPrepBenchmark {
  category: string;
  minMinutes: number;
  maxMinutes: number;
}

export interface AnalyticsSampleData {
  orders: AnalyticsSampleOrder[];
  items: AnalyticsSampleItem[];
  benchmarks: AnalyticsPrepBenchmark[];
}

// ---- New: real analytics report types ----
export interface AnalyticsSaleItem {
  menuItemId: number;
  name: string;
  quantity: number;
  revenue: number;
}

export interface AnalyticsSale {
  paymentId: number;
  billId: number;
  orderId: number;
  paidAt: Date;
  method: string;
  status: string;
  total: number; // bill.total_amount (after discount)
  discount: number; // bill.discount_amount
  refunded: number; // bill.refunded_amount
  items: AnalyticsSaleItem[];
}

export interface AnalyticsRefund {
  refundId: number;
  billId: number;
  type: string;
  amount: number;
  reason: string;
  approvedBy: string;
  createdAt: Date;
  items: { menuItemId: number; name: string; quantity: number; amount: number }[];
}

export interface AnalyticsReport {
  sales: AnalyticsSale[];
  refunds: AnalyticsRefund[];
}

interface StaffProfileRow {
  user_id: string;
  display_name: string;
  email: string | null;
  username: string | null;
  role: StaffRole;
  is_active: boolean;
  created_at: string;
}

interface AnalyticsOrderRow {
  order_id: number;
  created_at: string;
}

interface AnalyticsBillRow {
  bill_id: number;
  order_id: number;
  total_amount: number;
}

interface AnalyticsPaymentRow {
  bill_id: number;
}

interface AnalyticsOrderItemRow {
  order_id: number;
  menu_id: number;
  quantity: number;
  item_subtotal: number;
}

interface AnalyticsMenuRow {
  menu_id: number;
  menu_name: string;
  menu_category: string;
}

interface AnalyticsBenchmarkRow {
  category_name: string;
  benchmark_min_minutes: number;
  benchmark_max_minutes: number;
}

// ---- New: row shapes for the real analytics report ----
interface ReportPaymentRow {
  payment_id: number;
  payment_method: string;
  paid_at: string;
  bill: {
    bill_id: number;
    order_id: number;
    total_amount: number;
    discount_amount: number | null;
    refunded_amount: number;
    bill_status: string;
    orders: {
      order_id: number;
      is_sample: boolean;
      order_item: {
        menu_id: number;
        quantity: number;
        item_subtotal: number;
        menu: { menu_name: string } | null;
      }[];
    } | null;
  } | null;
}

interface ReportRefundRow {
  refund_id: number;
  bill_id: number;
  refund_type: string;
  amount: number;
  reason: string;
  approved_by: string | null;
  created_at: string;
  bill: { orders: { is_sample: boolean } | null } | null;
  refund_item: {
    quantity: number;
    amount: number;
    order_item: { menu_id: number; menu: { menu_name: string } | null } | null;
  }[];
}

declare global {
  interface Window {
    __SUPABASE_CONFIG__?: SupabaseRuntimeConfig;
  }
}

@Injectable({ providedIn: 'root' })
export class SupabaseService {
  readonly client: SupabaseClient;

  constructor() {
    const config = window.__SUPABASE_CONFIG__;
    const url = config?.url || environment.supabaseUrl;
    const key = config?.publishableKey || environment.supabaseAnonKey;

    if (!url || !key) {
      throw new Error('Supabase is not configured. Set public/supabase-config.js or environment.ts.');
    }

    this.client = createClient(url, key, {
      auth: { storageKey: 'kkan-staff-auth' },
    });
  }

  async signIn(email: string, password: string) {
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data.user;
  }

  async signOut(): Promise<void> {
    const { data: sessionData, error: sessionError } = await this.client.auth.getSession();
    if (sessionError) throw sessionError;

    let auditError: Error | null = null;
    if (sessionData.session) {
      try {
        await this.recordStaffAuthEvent('staff_signed_out');
      } catch (error) {
        auditError = error instanceof Error ? error : new Error('Unable to record sign-out.');
      }
    }

    const { error } = await this.client.auth.signOut();
    if (error) throw error;
    if (auditError) throw auditError;
  }

  async recordStaffAuthEvent(eventType: 'staff_signed_in' | 'staff_signed_out'): Promise<void> {
    const { error } = await this.client.rpc('record_staff_auth_event', { p_event_type: eventType });
    if (error) throw error;
  }

  async getCurrentStaffProfile(): Promise<StaffProfile | null> {
    const { data: userData, error: userError } = await this.client.auth.getUser();
    if (userError) throw userError;
    if (!userData.user) return null;

    const { data, error } = await this.client
      .from('profiles')
      .select('user_id,display_name,email,username,role,is_active,created_at')
      .eq('user_id', userData.user.id)
      .maybeSingle<StaffProfileRow>();
    if (error) throw error;
    return data ? this.toStaffProfile(data) : null;
  }

  async listStaffProfiles(): Promise<StaffProfile[]> {
    const [{ data, error }, lastSignIns, pendingInvites] = await Promise.all([
      this.client
        .from('profiles')
        .select('user_id,display_name,email,username,role,is_active,created_at')
        .order('created_at', { ascending: false })
        .returns<StaffProfileRow[]>(),
      this.client.rpc('staff_last_sign_ins'),
      this.client.rpc('pending_staff_invites'),
    ]);
    if (error) throw error;

    // These two lookups are extras; the list still works if they fail.
    const lastSeen = new Map<string, Date>(
      ((lastSignIns.data ?? []) as { user_id: string; last_sign_in: string }[])
        .map((row) => [row.user_id, new Date(row.last_sign_in)]),
    );
    const pending = new Set<string>(
      ((pendingInvites.data ?? []) as { user_id: string }[]).map((row) => row.user_id),
    );
    return data.map((row) => ({
      ...this.toStaffProfile(row),
      lastSignInAt: lastSeen.get(row.user_id) ?? null,
      pending: pending.has(row.user_id),
    }));
  }

  async updateStaffProfile(
    id: string,
    updates: Pick<StaffProfile, 'name' | 'username' | 'role' | 'active'>,
  ): Promise<void> {
    const { error } = await this.client
      .from('profiles')
      .update({
        display_name: updates.name.trim(),
        username: updates.username.trim().toLowerCase(),
        role: updates.role,
        is_active: updates.active,
      })
      .eq('user_id', id);
    if (error) throw error;
  }

  async inviteStaffUser(input: StaffInviteInput): Promise<InvitedStaffUser> {
    const { data: sessionData, error: sessionError } = await this.client.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session) {
      throw new Error('Please sign in as an admin to invite staff.');
    }

    const { data, error } = await this.client.functions.invoke<{ user: InvitedStaffUser }>(
      'admin-invite-user',
      { body: input },
    );
    if (error) throw await this.functionError(error, 'Could not send the invitation.');
    if (!data?.user) throw new Error('The invitation was not completed. Please try again.');
    return data.user;
  }

  async inviteOtpPending(): Promise<boolean> {
    const { data, error } = await this.client.rpc('my_invite_pending');
    if (error) throw error;
    return data === true;
  }

  async verifyInviteOtp(code: string): Promise<void> {
    const { error } = await this.client.functions.invoke('verify-invite-otp', { body: { code } });
    if (error) throw await this.functionError(error, 'Could not check the code. Please try again.');
  }

  // Edge function errors arrive as a generic message; this pulls out the real one.
  private async functionError(error: unknown, fallback: string): Promise<Error> {
    const response = (error as { context?: Response } | null)?.context;
    if (response && typeof response.json === 'function') {
      try {
        const body = await response.json();
        if (typeof body?.error === 'string') return new Error(body.error);
      } catch {
        // fall through to the fallback message
      }
    }
    return new Error(fallback);
  }

  async getAuditLogPage(
    page: number,
    pageSize: number,
    filters: AuditFilters,
  ): Promise<AuditLogPage> {
    const start = page * pageSize;
    const end = start + pageSize - 1;
    const [{ data, error, count }, counts] = await Promise.all([
      this.auditLogQuery(filters).range(start, end),
      this.getAuditCounts(),
    ]);
    if (error) throw error;
    return {
      events: (data ?? []).map((row) => this.toAuditEvent(row)),
      totalCount: count ?? 0,
      counts,
    };
  }
    async getPaymentEvents(opts: { from?: Date; to?: Date; limit?: number; offset?: number } = {}): Promise<PaymentAuditRecord[]> {
    const limit = opts.limit ?? 15;
    const offset = opts.offset ?? 0;
    let query = this.client
      .from('payment')
      .select('payment_id,bill_id,payment_method,paid_at,bill(total_amount)')
      .in('payment_status', PAID_PAYMENT_STATUSES)
      .not('paid_at', 'is', null)
      .order('paid_at', { ascending: false });
    if (opts.to) query = query.lte('paid_at', opts.to.toISOString());
    if (opts.from) query = query.gt('paid_at', opts.from.toISOString());
    const { data, error } = await query.range(offset, offset + limit - 1).returns<PaymentAuditRow[]>();
    if (error) throw error;
    return (data ?? []).map((row) => {
      const bill = Array.isArray(row.bill) ? row.bill[0] : row.bill;
      const amount = bill?.total_amount != null ? Number(bill.total_amount) : null;
      const method = String(row.payment_method ?? '').toLowerCase();
      return {
        id: String(row.payment_id),
        billId: row.bill_id,
        method,
        channel: method === 'cash' ? 'cashier' : 'qr',
        amount: amount !== null && Number.isFinite(amount) ? amount : null,
        paidAt: new Date(row.paid_at),
      };
    });
  }

  async getPaymentCount(): Promise<number> {
    const { count, error } = await this.client
      .from('payment')
      .select('payment_id', { count: 'exact', head: true })
      .in('payment_status', PAID_PAYMENT_STATUSES)
      .not('paid_at', 'is', null);
    if (error) throw error;
    return count ?? 0;
  }

  async exportAuditLog(filters: AuditFilters): Promise<AuditEventRecord[]> {
    const batchSize = 1000;
    const events: AuditEventRecord[] = [];
    for (let start = 0; ; start += batchSize) {
      const { data, error } = await this.auditLogQuery(filters).range(start, start + batchSize - 1);
      if (error) throw error;
      const rows = data ?? [];
      events.push(...rows.map((row) => this.toAuditEvent(row)));
      if (rows.length < batchSize) return events;
    }
  }

  // ---- OLD: sample analytics (kept in case another page still uses it) ----
  async getAnalyticsSampleData(
    start: Date,
    end: Date,
    mode: 'sample' | 'real' = 'sample',
  ): Promise<AnalyticsSampleData> {
    let ordersFilter = this.client
      .from('orders')
      .select('order_id,created_at')
      .gte('created_at', start.toISOString())
      .lte('created_at', end.toISOString());
    ordersFilter =
      mode === 'sample'
        ? ordersFilter.eq('is_sample', true)
        : ordersFilter.or('is_sample.is.null,is_sample.eq.false');

    const [ordersResult, benchmarksResult] = await Promise.all([
      ordersFilter
        .order('created_at', { ascending: true })
        .returns<AnalyticsOrderRow[]>(),
      this.client
        .from('category_benchmark')
        .select('category_name,benchmark_min_minutes,benchmark_max_minutes')
        .order('category_id', { ascending: true })
        .returns<AnalyticsBenchmarkRow[]>(),
    ]);
    if (ordersResult.error) throw ordersResult.error;
    if (benchmarksResult.error) throw benchmarksResult.error;

    const benchmarks = (benchmarksResult.data ?? []).map((row) => ({
      category: row.category_name,
      minMinutes: row.benchmark_min_minutes,
      maxMinutes: row.benchmark_max_minutes,
    }));
    const orderRows = ordersResult.data ?? [];
    if (!orderRows.length) return { orders: [], items: [], benchmarks };

    const orderIds = orderRows.map((row) => row.order_id);
    const { data: bills, error: billsError } = await this.client
      .from('bill')
      .select('bill_id,order_id,total_amount')
      .in('order_id', orderIds)
      .eq('bill_status', 'paid')
      .returns<AnalyticsBillRow[]>();
    if (billsError) throw billsError;
    if (!bills?.length) return { orders: [], items: [], benchmarks };

    let paidBills = bills;
    if (mode === 'sample') {
      const billIds = bills.map((row) => row.bill_id);
      const { data: payments, error: paymentsError } = await this.client
        .from('payment')
        .select('bill_id')
        .in('bill_id', billIds)
        .in('payment_status', ['paid', 'completed', 'verified'])
        .returns<AnalyticsPaymentRow[]>();
      if (paymentsError) throw paymentsError;
      const paidBillIds = new Set((payments ?? []).map((row) => row.bill_id));
      paidBills = bills.filter((row) => paidBillIds.has(row.bill_id));
    }

    const paidOrderIds = [...new Set(paidBills.map((row) => row.order_id))];
    const orderById = new Map(orderRows.map((row) => [row.order_id, row]));
    const orders: AnalyticsSampleOrder[] = paidBills.flatMap((bill) => {
      const order = orderById.get(bill.order_id);
      return order
        ? [{ id: order.order_id, createdAt: new Date(order.created_at), total: Number(bill.total_amount) }]
        : [];
    });
    if (!paidOrderIds.length) return { orders: [], items: [], benchmarks };

    const { data: orderItems, error: itemsError } = await this.client
      .from('order_item')
      .select('order_id,menu_id,quantity,item_subtotal')
      .in('order_id', paidOrderIds)
      .returns<AnalyticsOrderItemRow[]>();
    if (itemsError) throw itemsError;
    const itemRows = orderItems ?? [];
    const menuIds = [...new Set(itemRows.map((row) => row.menu_id))];
    if (!menuIds.length) return { orders, items: [], benchmarks };

    const { data: menuItems, error: menuError } = await this.client
      .from('menu')
      .select('menu_id,menu_name,menu_category')
      .in('menu_id', menuIds)
      .returns<AnalyticsMenuRow[]>();
    if (menuError) throw menuError;
    const menuById = new Map((menuItems ?? []).map((row) => [row.menu_id, row]));
    const items = itemRows.flatMap((row) => {
      const menuItem = menuById.get(row.menu_id);
      return menuItem
        ? [{
            orderId: row.order_id,
            menuItemId: row.menu_id,
            name: menuItem.menu_name,
            category: menuItem.menu_category,
            quantity: row.quantity,
            revenue: Number(row.item_subtotal),
          }]
        : [];
    });

    return { orders, items, benchmarks };
  }

  // ---- NEW: real analytics report (payments + refunds in a date range) ----
  async getAnalyticsReport(start: Date, endExclusive: Date): Promise<AnalyticsReport> {
    const [paymentsResult, refundsResult] = await Promise.all([
      this.client
        .from('payment')
        .select(`payment_id,payment_method,paid_at,
          bill:bill_id(bill_id,order_id,total_amount,discount_amount,refunded_amount,bill_status,
            orders:order_id(order_id,is_sample,
              order_item(menu_id,quantity,item_subtotal,menu:menu_id(menu_name))))`)
        .in('payment_status', ['paid', 'completed', 'verified'])
        .gte('paid_at', start.toISOString())
        .lt('paid_at', endExclusive.toISOString())
        .order('paid_at', { ascending: false })
        .returns<ReportPaymentRow[]>(),
      this.client
        .from('refund')
        .select(`refund_id,bill_id,refund_type,amount,reason,approved_by,created_at,
          bill:bill_id(orders:order_id(is_sample)),
          refund_item(quantity,amount,order_item:order_item_id(menu_id,menu:menu_id(menu_name)))`)
        .gte('created_at', start.toISOString())
        .lt('created_at', endExclusive.toISOString())
        .order('created_at', { ascending: false })
        .returns<ReportRefundRow[]>(),
    ]);
    if (paymentsResult.error) throw paymentsResult.error;
    if (refundsResult.error) throw refundsResult.error;

    const sales: AnalyticsSale[] = (paymentsResult.data ?? []).flatMap((row) => {
      const bill = row.bill;
      const order = bill?.orders;
      if (!bill || !order || order.is_sample) return [];
      if (!['paid', 'partially_refunded', 'voided'].includes(bill.bill_status)) return [];
      return [{
        paymentId: row.payment_id,
        billId: bill.bill_id,
        orderId: bill.order_id,
        paidAt: new Date(row.paid_at),
        method: row.payment_method,
        status: bill.bill_status,
        total: Number(bill.total_amount),
        discount: Number(bill.discount_amount ?? 0),
        refunded: Number(bill.refunded_amount),
        items: (order.order_item ?? []).map((i) => ({
          menuItemId: i.menu_id,
          name: i.menu?.menu_name ?? `Item #${i.menu_id}`,
          quantity: i.quantity,
          revenue: Number(i.item_subtotal),
        })),
      }];
    });

    const refunds: AnalyticsRefund[] = (refundsResult.data ?? []).flatMap((row) => {
      const order = row.bill?.orders;
if (!order || order.is_sample) return [];
      return [{
        refundId: row.refund_id,
        billId: row.bill_id,
        type: row.refund_type,
        amount: Number(row.amount),
        reason: row.reason,
        approvedBy: row.approved_by ?? '—',
        createdAt: new Date(row.created_at),
        items: (row.refund_item ?? []).flatMap((ri) =>
          ri.order_item
            ? [{
                menuItemId: ri.order_item.menu_id,
                name: ri.order_item.menu?.menu_name ?? `Item #${ri.order_item.menu_id}`,
                quantity: ri.quantity,
                amount: Number(ri.amount),
              }]
            : [],
        ),
      }];
    });

    return { sales, refunds };
  }

  private auditLogQuery(filters: AuditFilters) {
    let query = this.client
      .from('audit_log')
      .select('id,event_type,actor_user_id,actor_name,subject_user_id,subject_name,summary,details,severity,created_at', { count: 'exact' })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });
    if (filters.severity && filters.severity !== 'all') query = query.eq('severity', filters.severity);
    if (filters.eventType && filters.eventType !== 'all') query = query.eq('event_type', filters.eventType);
    if (filters.actorUserId && filters.actorUserId !== 'all') query = query.eq('actor_user_id', filters.actorUserId);
    if (filters.search?.trim()) {
      const searchPattern = `%${filters.search.trim().split(/\s+/).join('%')}%`;
      query = query.ilike('summary', searchPattern);
    }
    return query.returns<AuditLogRow[]>();
  }

  async getAuditCounts(): Promise<Record<AuditSeverity, number>> {
    const severities: AuditSeverity[] = ['info', 'warn', 'critical'];
    const results = await Promise.all(severities.map(async (severity) => {
      const { count, error } = await this.client
        .from('audit_log')
        .select('id', { count: 'exact', head: true })
        .eq('severity', severity);
      if (error) throw error;
      return [severity, count ?? 0] as const;
    }));
    return Object.fromEntries(results) as Record<AuditSeverity, number>;
  }

  private toAuditEvent(row: AuditLogRow): AuditEventRecord {
    return {
      id: row.id,
      eventType: row.event_type,
      actorUserId: row.actor_user_id,
      actorName: row.actor_name,
      subjectUserId: row.subject_user_id,
      subjectName: row.subject_name,
      summary: row.summary,
      details: row.details,
      severity: row.severity,
      createdAt: new Date(row.created_at),
    };
  }

  private toStaffProfile(row: StaffProfileRow): StaffProfile {
    return {
      id: row.user_id,
      name: row.display_name,
      email: row.email ?? '',
      username: row.username ?? '',
      role: row.role,
      active: row.is_active,
      createdAt: new Date(row.created_at),
    };
  }
}