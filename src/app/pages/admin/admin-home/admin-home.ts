import { Component, DestroyRef, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import {
  SupabaseService,
  type AnalyticsSampleData,
  type AuditEventRecord,
  type StaffProfile,
} from '../../../store/supabase.service';
import { InventoryStore, stockStatus } from '../../../store/inventory-store';
import { AdminLiveService } from '../../../services/admin-live.service';

function startOfDay(d: Date): Date {
  const r = new Date(d);
  r.setHours(0, 0, 0, 0);
  return r;
}

function peso(n: number): string {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 }).format(n);
}

@Component({
  selector: 'app-admin-home',
  imports: [RouterLink, DecimalPipe],
  templateUrl: './admin-home.html',
})
export class AdminHome implements OnInit {
  private supabase = inject(SupabaseService);
  private inventory = inject(InventoryStore);
  live = inject(AdminLiveService);
  private reloadTimer = 0;
  lastUpdated = signal<Date | null>(null);

  loading = signal(true);
  error = signal('');
  adminName = signal('');
  now = signal(new Date());

  private analytics = signal<AnalyticsSampleData>({ orders: [], items: [], benchmarks: [] });
  recent = signal<AuditEventRecord[]>([]);
  warnCount = signal(0);
  criticalCount = signal(0);
  staff = signal<StaffProfile[]>([]);

  quickActions = [
    { icon: '🍽', label: 'Add menu item', hint: 'Menu Manager', link: '/admin/menu' },
    { icon: '🔲', label: 'Manage table QRs', hint: 'Generate or refresh codes', link: '/admin/qr' },
    { icon: '👥', label: 'Invite staff', hint: 'User Management', link: '/admin/users' },
    { icon: '📦', label: 'New purchase order', hint: 'Restock ingredients', link: '/inventory/purchase-orders' },
  ];

  greeting = computed(() => {
    const h = this.now().getHours();
    const part = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    return this.adminName() ? `${part}, ${this.adminName()}` : part;
  });

  dateLabel = computed(() =>
    this.now().toLocaleDateString('en-PH', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }));

  /** Last 7 days of paid sales, oldest first. */
  days = computed(() => {
    const today = startOfDay(this.now());
    const map = new Map<string, { sales: number; orders: number }>();
    for (const o of this.analytics().orders) {
      const key = startOfDay(o.createdAt).toDateString();
      const s = map.get(key) ?? { sales: 0, orders: 0 };
      s.sales += o.total;
      s.orders++;
      map.set(key, s);
    }
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(today);
      d.setDate(today.getDate() - (6 - i));
      const s = map.get(d.toDateString());
      return {
        label: d.toLocaleDateString('en-PH', { weekday: 'short' }),
        date: d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }),
        sales: s?.sales ?? 0,
        orders: s?.orders ?? 0,
        isToday: i === 6,
      };
    });
  });

  maxSales = computed(() => Math.max(1, ...this.days().map(d => d.sales)));
  weekTotal = computed(() => this.days().reduce((a, d) => a + d.sales, 0));
  weekOrders = computed(() => this.days().reduce((a, d) => a + d.orders, 0));

  kpis = computed(() => {
    const d = this.days();
    const today = d[6];
    const yesterday = d[5];
    const delta = yesterday.sales > 0 ? ((today.sales - yesterday.sales) / yesterday.sales) * 100 : null;
    const aov = today.orders ? today.sales / today.orders : 0;
    const alerts = this.alertCount();
    return [
      {
        label: "Today's Sales", value: peso(today.sales), color: '#7A3B1E', icon: '💰',
        sub: delta === null ? 'No sales yesterday to compare' : `${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta).toFixed(0)}% vs yesterday`,
        subColor: delta === null ? '#9B7B5A' : delta >= 0 ? '#4A7C59' : '#C0392B',
      },
      {
        label: 'Orders Today', value: String(today.orders), color: '#4A7C59', icon: '🧾',
        sub: `${this.weekOrders()} orders in the last 7 days`, subColor: '#9B7B5A',
      },
      {
        label: 'Avg. Order Value', value: today.orders ? peso(aov) : '—', color: '#8B6914', icon: '📈',
        sub: this.weekOrders() ? `7-day avg ${peso(this.weekTotal() / this.weekOrders())}` : 'No data yet', subColor: '#9B7B5A',
      },
      {
        label: 'Stock Alerts', value: String(alerts), color: alerts ? '#C0392B' : '#4A7C59', icon: '⚠️',
        sub: alerts ? `${this.criticalStock().length} critical · ${this.lowStock().length} low` : 'All ingredients healthy', subColor: alerts ? '#C0392B' : '#4A7C59',
      },
    ];
  });

  bestSellers = computed(() => {
    const start = startOfDay(this.now());
    start.setDate(start.getDate() - 6);
    const orderDate = new Map(this.analytics().orders.map(o => [o.id, o.createdAt]));
    const map = new Map<number, { name: string; count: number; revenue: number }>();
    for (const it of this.analytics().items) {
      const at = orderDate.get(it.orderId);
      if (!at || at < start) continue;
      const p = map.get(it.menuItemId) ?? { name: it.name, count: 0, revenue: 0 };
      p.count += it.quantity;
      p.revenue += it.revenue;
      map.set(it.menuItemId, p);
    }
    return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 5);
  });
  maxCount = computed(() => this.bestSellers()[0]?.count ?? 1);

  private statusList = computed(() =>
    this.inventory.ingredients().map(i => ({ ing: i, status: stockStatus(i) })));
  criticalStock = computed(() => this.statusList().filter(s => s.status === 'Critical'));
  lowStock = computed(() => this.statusList().filter(s => s.status === 'Low'));
  alertCount = computed(() => this.criticalStock().length + this.lowStock().length);
  stockAlerts = computed(() =>
    [...this.criticalStock(), ...this.lowStock()].slice(0, 6).map(s => ({
      name: s.ing.name,
      uom: s.ing.uom,
      stock: s.ing.currentStock,
      reorder: s.ing.reorderPoint,
      status: s.status,
      pct: Math.min(100, s.ing.reorderPoint > 0 ? (s.ing.currentStock / s.ing.reorderPoint) * 100 : 0),
    })));

  openPOs = computed(() =>
    this.inventory.purchaseOrders().filter(p => p.status === 'Sent' || p.status === 'Partial').length);

  activeStaff = computed(() => this.staff().filter(s => s.active && !s.pending));
  pendingStaff = computed(() => this.staff().filter(s => s.pending).length);
  roleCounts = computed(() => {
    const a = this.activeStaff();
    return [
      { role: 'Admin', icon: '👑', n: a.filter(s => s.role === 'admin').length },
      { role: 'Cashier', icon: '🖥', n: a.filter(s => s.role === 'cashier').length },
      { role: 'Kitchen', icon: '👨‍🍳', n: a.filter(s => s.role === 'kitchen').length },
    ];
  });

  constructor() {
    // Realtime: any relevant change in the database refreshes the dashboard (debounced).
    effect(() => {
      const t = this.live.tick();
      if (t === 0) return;
      untracked(() => {
        window.clearTimeout(this.reloadTimer);
        this.reloadTimer = window.setTimeout(() => void this.load(true), 800);
      });
    });
    // Keep "5m ago" labels and the day boundary fresh.
    const clock = window.setInterval(() => this.now.set(new Date()), 30_000);
    inject(DestroyRef).onDestroy(() => {
      window.clearInterval(clock);
      window.clearTimeout(this.reloadTimer);
    });
  }

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  async load(silent = false): Promise<void> {
    if (!silent) this.loading.set(true);
    this.error.set('');
    this.now.set(new Date());
    try {
      const profile = await this.supabase.getCurrentStaffProfile();
      this.adminName.set(profile?.name?.split(' ')[0] ?? '');

      const end = new Date();
      const start = startOfDay(end);
      start.setDate(start.getDate() - 6);

      const [analytics, audit, staff] = await Promise.allSettled([
        this.supabase.getAnalyticsSampleData(start, end, 'real'),
        this.supabase.getAuditLogPage(0, 6, {}),
        this.supabase.listStaffProfiles(),
      ]);
      if (analytics.status === 'fulfilled') this.analytics.set(analytics.value);
      if (audit.status === 'fulfilled') {
        this.recent.set(audit.value.events);
        this.warnCount.set(audit.value.counts.warn);
        this.criticalCount.set(audit.value.counts.critical);
      }
      if (staff.status === 'fulfilled') this.staff.set(staff.value);
      if ([analytics, audit, staff].some(r => r.status === 'rejected')) {
        this.error.set('Some dashboard data could not be loaded. Try refreshing.');
      }
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Unable to load the dashboard.');
    } finally {
      this.loading.set(false);
      this.lastUpdated.set(new Date());
    }
  }

  timeAgo(d: Date): string {
    const mins = Math.floor((this.now().getTime() - d.getTime()) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    return days < 7 ? `${days}d ago` : d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
  }

  sevColor(sev: string): string {
    return sev === 'critical' ? '#C0392B' : sev === 'warn' ? '#D4A843' : '#4A7C59';
  }

  barHeight(sales: number): number {
    return sales > 0 ? Math.max(6, (sales / this.maxSales()) * 100) : 0;
  }

  peso = peso;
}
