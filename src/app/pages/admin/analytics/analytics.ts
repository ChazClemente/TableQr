import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SupabaseService, type AnalyticsReport } from '../../../store/supabase.service';
import { downloadFile } from '../../../shared/download';
import { NumPipe } from '../../../shared/num.pipe';

const TZ = 'Asia/Manila';

// 'YYYY-MM-DD' in Manila time
function manilaDateKey(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(date);
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

@Component({
  selector: 'app-analytics',
  imports: [RouterLink, NumPipe],
  templateUrl: './analytics.html',
})
export class Analytics implements OnInit {
  private supabase = inject(SupabaseService);
  private cdr = inject(ChangeDetectorRef);

  modes = ['daily', 'monthly'] as const;
  mode: 'daily' | 'monthly' = 'daily';
  selectedDate = manilaDateKey(new Date());
  selectedMonth = manilaDateKey(new Date()).slice(0, 7);
  search = '';
  expandedBillId: number | null = null;

  report: AnalyticsReport = { sales: [], refunds: [] };
  periodLabel = '';
  loading = true;
  accessGranted = false;
  error = '';

  async ngOnInit(): Promise<void> {
    await this.apply();
  }

  setMode(mode: 'daily' | 'monthly'): void {
    this.mode = mode;
  }

  // Start (inclusive) and end (exclusive) of the selected period, in Manila time
  private getRange(): { start: Date; end: Date } {
    if (this.mode === 'daily') {
      const start = new Date(`${this.selectedDate}T00:00:00+08:00`);
      return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
    }
    const [year, month] = this.selectedMonth.split('-').map(Number);
    const nextYear = month === 12 ? year + 1 : year;
    const nextMonth = month === 12 ? 1 : month + 1;
    return {
      start: new Date(`${this.selectedMonth}-01T00:00:00+08:00`),
      end: new Date(`${nextYear}-${String(nextMonth).padStart(2, '0')}-01T00:00:00+08:00`),
    };
  }

  async apply(): Promise<void> {
    this.loading = true;
    this.error = '';
    this.accessGranted = false;
    this.expandedBillId = null;

    try {
      const profile = await this.supabase.getCurrentStaffProfile();
      if (!profile) {
        this.error = 'Sign in with a Supabase staff account to view analytics.';
        return;
      }
      if (!profile.active || profile.role !== 'admin') {
        this.error = 'Analytics are available to active administrators only.';
        return;
      }
      if (this.mode === 'daily' ? !this.selectedDate : !this.selectedMonth) {
        this.error = 'Please pick a date first.';
        return;
      }

      const { start, end } = this.getRange();
      this.report = await this.supabase.getAnalyticsReport(start, end);
      this.periodLabel =
        this.mode === 'daily'
          ? start.toLocaleDateString('en-PH', { timeZone: TZ, dateStyle: 'long' })
          : start.toLocaleDateString('en-PH', { timeZone: TZ, month: 'long', year: 'numeric' });
      this.accessGranted = true;
    } catch (error) {
      this.error = this.errorMessage(error, 'Unable to load analytics data.');
    } finally {
      this.loading = false;
      this.cdr.detectChanges();
    }
  }

  // ----- Totals -----
  get totalDiscounts(): number {
    return this.report.sales.reduce((sum, s) => sum + s.discount, 0);
  }

  get grossSales(): number {
    return this.report.sales.reduce((sum, s) => sum + s.total + s.discount, 0);
  }

  get totalRefunds(): number {
    return this.report.refunds.reduce((sum, r) => sum + r.amount, 0);
  }

  get netSales(): number {
    return this.grossSales - this.totalDiscounts - this.totalRefunds;
  }

  get itemsSold(): number {
    return this.report.sales.reduce((sum, s) => sum + s.items.reduce((n, i) => n + i.quantity, 0), 0);
  }

  get kpis() {
    return [
      { label: 'Gross Sales', value: `₱${this.fmt(this.grossSales)}`, sub: 'before discounts', color: '#7A3B1E' },
      { label: 'Net Sales', value: `₱${this.fmt(this.netSales)}`, sub: 'after discounts & refunds', color: '#4A7C59' },
      { label: 'Transactions', value: this.report.sales.length.toLocaleString(), sub: 'paid bills', color: '#8B6914' },
      { label: 'Items Sold', value: this.itemsSold.toLocaleString(), sub: 'total quantity', color: '#2C6080' },
      { label: 'Discounts', value: `₱${this.fmt(this.totalDiscounts)}`, sub: 'given this period', color: '#9B7B5A' },
      { label: 'Refunds', value: `₱${this.fmt(this.totalRefunds)}`, sub: `${this.report.refunds.length} recorded`, color: '#C0392B' },
    ];
  }

  // ----- Payment methods -----
  get paymentBreakdown() {
    const map = new Map<string, { method: string; count: number; amount: number }>();
    for (const s of this.report.sales) {
      const row = map.get(s.method) ?? { method: s.method, count: 0, amount: 0 };
      row.count++;
      row.amount += s.total;
      map.set(s.method, row);
    }
    const total = [...map.values()].reduce((sum, r) => sum + r.amount, 0);
    return [...map.values()]
      .map((r) => ({ ...r, pct: total ? (r.amount / total) * 100 : 0 }))
      .sort((a, b) => b.amount - a.amount);
  }

  // ----- Purchased items -----
  get purchasedItems() {
    const map = new Map<number, { id: number; name: string; quantity: number; revenue: number; refundedQty: number }>();
    for (const s of this.report.sales) {
      for (const i of s.items) {
        const row = map.get(i.menuItemId) ?? { id: i.menuItemId, name: i.name, quantity: 0, revenue: 0, refundedQty: 0 };
        row.quantity += i.quantity;
        row.revenue += i.revenue;
        map.set(i.menuItemId, row);
      }
    }
    for (const r of this.report.refunds) {
      for (const i of r.items) {
        const row = map.get(i.menuItemId) ?? { id: i.menuItemId, name: i.name, quantity: 0, revenue: 0, refundedQty: 0 };
        row.refundedQty += i.quantity;
        map.set(i.menuItemId, row);
      }
    }
    return [...map.values()]
      .map((r) => ({
        ...r,
        netQty: r.quantity - r.refundedQty,
        unitPrice: r.quantity ? r.revenue / r.quantity : 0,
      }))
      .sort((a, b) => b.netQty - a.netQty);
  }

  get topSellers() {
  return this.purchasedItems
    .filter((item) => item.quantity > 0)
    .sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name));
}

  get maxNetQty(): number {
    return Math.max(1, ...this.purchasedItems.map((i) => i.netQty));
  }

  // ----- Daily chart (monthly mode) -----
  get dailySales() {
    const [year, month] = this.selectedMonth.split('-').map(Number);
    const daysInMonth = new Date(year, month, 0).getDate();
    const byDay = new Map<string, { sales: number; count: number }>();
    for (const s of this.report.sales) {
      const key = manilaDateKey(s.paidAt);
      const row = byDay.get(key) ?? { sales: 0, count: 0 };
      row.sales += s.total;
      row.count++;
      byDay.set(key, row);
    }
    return Array.from({ length: daysInMonth }, (_, i) => {
      const day = i + 1;
      const row = byDay.get(`${this.selectedMonth}-${String(day).padStart(2, '0')}`);
      return { day, sales: row?.sales ?? 0, count: row?.count ?? 0 };
    });
  }

  get maxDailySales(): number {
    return Math.max(0, ...this.dailySales.map((d) => d.sales));
  }

  barPct(sales: number): number {
    return this.maxDailySales > 0 ? (sales / this.maxDailySales) * 100 : 0;
  }

  // ----- Transactions -----
  get filteredSales() {
    const q = this.search.trim().toLowerCase();
    if (!q) return this.report.sales;
    return this.report.sales.filter(
      (s) =>
        String(s.billId).includes(q) ||
        String(s.orderId).includes(q) ||
        s.method.toLowerCase().includes(q) ||
        s.items.some((i) => i.name.toLowerCase().includes(q)),
    );
  }

  toggleBill(billId: number): void {
    this.expandedBillId = this.expandedBillId === billId ? null : billId;
  }

  statusLabel(status: string): string {
    return status === 'partially_refunded' ? 'Partially refunded' : 'Paid';
  }

  methodLabel(method: string): string {
    return method.replace(/_/g, ' ');
  }

  formatTime(date: Date): string {
    return date.toLocaleString('en-PH', {
      timeZone: TZ,
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  fmt(value: number): string {
    return value.toLocaleString('en-PH', { maximumFractionDigits: 2 });
  }

  // ----- CSV -----
  handlePrint(): void {
  if (!this.accessGranted || this.loading) return;

  const source = document.getElementById('analytics-print-report');
  if (!source) return;

  const iframe = document.createElement('iframe');
  iframe.title = 'Analytics print preview';
  iframe.style.cssText = 'position:fixed;width:0;height:0;border:0;';
  document.body.appendChild(iframe);

  const printWindow = iframe.contentWindow;
  const printDocument = iframe.contentDocument;

  if (!printWindow || !printDocument) {
    iframe.remove();
    return;
  }

  printDocument.title = `Analytics Report - ${this.periodLabel}`;

  const style = printDocument.createElement('style');
  style.textContent = `
    @page { size: A4; margin: 12mm; }
    body { font: 11px Arial, sans-serif; color: #2C1810; }
    h1 { margin: 0; font-size: 22px; }
    h2 { margin: 18px 0 6px; font-size: 14px; break-after: avoid; }
    table { width: 100%; border-collapse: collapse; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th, td {
      border-bottom: 1px solid #C4A882;
      padding: 5px;
      text-align: left;
      vertical-align: top;
      overflow-wrap: anywhere;
    }
  `;

  printDocument.head.appendChild(style);
  for (const child of Array.from(source.children)) {
    printDocument.body.appendChild(printDocument.importNode(child, true));
  }

  printWindow.addEventListener('afterprint', () => iframe.remove(), { once: true });
  printWindow.focus();
  printWindow.print();
}

  private errorMessage(error: unknown, fallback: string): string {
    if (error instanceof Error) return error.message;
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
      return error.message;
    }
    return fallback;
  }
}