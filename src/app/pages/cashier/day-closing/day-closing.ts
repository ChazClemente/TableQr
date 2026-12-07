import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { CashierLayout } from '../../../components/cashier-layout/cashier-layout';
import {
  CashierStore,
  manilaToday,
  type DayClosing as DayClosingReport,
  type PeriodReport,
} from '../../../store/cashier-store';

@Component({
  selector: 'app-day-closing',
  imports: [CashierLayout, DatePipe],
  templateUrl: './day-closing.html',
})
export class DayClosingComponent {
  readonly store = inject(CashierStore);
  readonly today = new Date();

  readonly viewMode = signal<'today' | 'history' | 'reports'>('today');
  readonly state = signal<'idle' | 'counting' | 'report'>('idle');
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly showConfirmModal = signal(false);

  readonly cashDrawer = this.store.cashDrawer;
  readonly summary = this.store.dailySummary;
  readonly closing = this.store.todayClosing;

  readonly openBills = computed(() =>
    this.store.bills().filter((bill) => bill.status === 'open').length,
  );

  readonly pastClosings = computed(() => {
    const today = manilaToday();
    return this.store.closings().filter((closing) => closing.businessDate !== today);
  });

  readonly selectedPastReport = signal<DayClosingReport | null>(null);

  readonly cards = computed(() => {
    const summary = this.summary();

    return [
      { label: 'Transactions', value: summary.todayTxns.length, color: '#2C1810' },
      { label: 'Gross Sales', value: `₱${summary.grossSales.toLocaleString()}`, color: '#7A3B1E' },
      { label: 'Net Sales', value: `₱${summary.totalSales.toLocaleString()}`, color: '#7A3B1E' },
      { label: 'Cash Sales', value: `₱${summary.totalCash.toLocaleString()}`, color: '#4A7C59' },
      { label: 'E-Wallet', value: `₱${summary.totalEwallet.toLocaleString()}`, color: '#1E3A8A' },
    ];
  });

  readonly denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
  readonly counts = signal<Record<number, number>>({});
  readonly notes = signal('');

  readonly actualNum = computed(() =>
    this.denominations.reduce((total, denomination) => total + this.subtotal(denomination), 0),
  );

  readonly canClose = computed(() =>
    this.actualNum() > 0 && !this.closing() && !this.saving() && !this.moveSaving(),
  );

  readonly discrepancy = computed(() => {
    if (this.actualNum() <= 0) return 0;

    const difference = this.actualNum() - this.summary().expectedDrawer;
    return Math.round(difference * 100) / 100;
  });

  readonly hasDiscrepancy = computed(() => this.discrepancy() !== 0);

  readonly discrepancyColor = computed(() => {
    if (!this.hasDiscrepancy()) return '#4A7C59';
    return this.discrepancy() < 0 ? '#C0392B' : '#D4A843';
  });

  readonly status = computed<'open' | 'counting' | 'closed'>(() => {
    if (this.closing()) return 'closed';
    return this.state() === 'counting' ? 'counting' : 'open';
  });

  readonly statusLabel = computed(() => ({
    open: 'Open',
    counting: 'Counting',
    closed: 'Closed',
  })[this.status()]);

  readonly statusColor = computed(() => ({
    open: '#4A7C59',
    counting: '#D4A843',
    closed: '#7A3B1E',
  })[this.status()]);

  readonly reportColor = computed(() => {
    const closing = this.closing();
    if (!closing) return '#2C1810';
    return closing.discrepancy === 0 ? '#4A7C59' : '#C0392B';
  });

  readonly reportFlag = computed(() => (this.closing()?.discrepancy ?? 0) !== 0);

  readonly reportRows = computed(() => {
    const closing = this.closing();
    if (!closing) return [];

    return [
      ['Total Transactions', closing.totalTransactions],
      ['Gross Sales', `₱${closing.grossSales.toLocaleString()}`],
      ['Total Discounts', `-₱${closing.totalDiscounts.toLocaleString()}`],
      ['Total Refunds', `-₱${closing.totalRefunds.toLocaleString()}`],
      ['Net Sales', `₱${closing.netSales.toLocaleString()}`],
      ['Service Charges', `₱${closing.serviceCharges.toLocaleString()}`],
    ];
  });

  readonly cashMovements = this.store.cashMovements;
  readonly moveType = signal<'in' | 'out'>('in');
  readonly moveAmount = signal('');
  readonly moveReason = signal('');
  readonly moveError = signal<string | null>(null);
  readonly moveSaving = signal(false);

  readonly reportType = signal<'daily' | 'monthly'>('daily');
  readonly reportDate = signal(manilaToday());
  readonly reportMonth = signal(manilaToday().slice(0, 7));
  readonly periodReport = signal<PeriodReport | null>(null);
  readonly reportLoading = signal(false);
  readonly reportError = signal<string | null>(null);

  constructor() {
    void this.store.loadClosings().then(() => {
      if (this.closing()) this.state.set('report');
    });
  }

  subtotal(denomination: number): number {
    return denomination * (this.counts()[denomination] ?? 0);
  }

  setCount(denomination: number, event: Event): void {
    const input = event.target as HTMLInputElement;
    const value = Number(input.value);
    const count = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

    this.counts.update((counts) => ({ ...counts, [denomination]: count }));
    input.value = count ? String(count) : '';
  }

  onNotes(event: Event): void {
    this.notes.set((event.target as HTMLTextAreaElement).value);
  }

  async addMovement(): Promise<void> {
    if (this.moveSaving() || this.saving() || this.closing()) return;

    const amount = Number(this.moveAmount());
    const reason = this.moveReason().trim();

    if (!Number.isFinite(amount) || amount <= 0) {
      this.moveError.set('Enter an amount above 0.');
      return;
    }

    if (!reason) {
      this.moveError.set('Please enter a reason.');
      return;
    }

    this.moveSaving.set(true);
    this.moveError.set(null);

    try {
      await this.store.addCashMovement(this.moveType(), amount, reason);
      this.moveAmount.set('');
      this.moveReason.set('');
    } catch (error) {
      this.moveError.set(this.errorMessage(error, 'Could not save the cash movement.'));
      if (this.closing()) this.state.set('report');
    } finally {
      this.moveSaving.set(false);
    }
  }

  initiateCloseDay(): void {
    if (this.canClose()) this.showConfirmModal.set(true);
  }

  cancelCloseDay(): void {
    this.showConfirmModal.set(false);
  }

  async confirmCloseDay(): Promise<void> {
    this.showConfirmModal.set(false);
    if (!this.canClose()) return;

    this.saving.set(true);
    this.error.set(null);

    try {
      await this.store.closeDay(this.actualNum(), this.notes(), this.counts());
      this.state.set('report');
    } catch (error) {
      this.error.set(this.errorMessage(error, 'Could not close the day.'));
      if (this.closing()) this.state.set('report');
    } finally {
      this.saving.set(false);
    }
  }

  viewPastReport(report: DayClosingReport): void {
    this.selectedPastReport.set(report);
  }

  closePastReport(): void {
    this.selectedPastReport.set(null);
  }

  async loadReport(): Promise<void> {
    if (this.reportLoading()) return;

    const type = this.reportType();
    const value = type === 'daily' ? this.reportDate() : this.reportMonth();

    this.periodReport.set(null);
    this.reportError.set(null);

    if (!value) {
      this.reportError.set(type === 'daily' ? 'Pick a date first.' : 'Pick a month first.');
      return;
    }

    this.reportLoading.set(true);

    try {
      this.periodReport.set(await this.store.buildReport(type, value));
    } catch (error) {
      this.reportError.set(this.errorMessage(error, 'Could not generate the report.'));
    } finally {
      this.reportLoading.set(false);
    }
  }

  exportCsv(): void {
    const report = this.periodReport();
    if (!report) return;

    const row = (...cells: (string | number)[]) =>
      cells.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(',');

    const lines = [
      row('Report', report.label),
      row('Gross Sales', report.grossSales),
      row('Discounts', report.totalDiscounts),
      row('Refunds', report.totalRefunds),
      row('Net Sales', report.netSales),
      row('Cash Sales', report.cashSales),
      row('E-Wallet Sales', report.ewalletSales),
      row('Service Charges', report.serviceCharges),
      row('Total Transactions', report.totalTransactions),
      '',
      row('Date', 'Transactions', 'Net Sales'),
      ...report.days.map((day) => row(day.date, day.transactions, day.netSales)),
      '',
      row('Bill #', 'Date/Time', 'Type', 'Payment', 'Total', 'Refunded'),
      ...report.txns.map((transaction) => row(
        transaction.billId,
        transaction.settledAt.toLocaleString('en-PH', { timeZone: 'Asia/Manila' }),
        transaction.orderType,
        transaction.paymentMethod,
        transaction.total,
        transaction.refundedAmount ?? 0,
      )),
    ];

    const blob = new Blob(['\uFEFF', lines.join('\r\n')], {
      type: 'text/csv;charset=utf-8',
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `report-${report.key}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  handlePrint(elementId = 'print-report'): void {
    const printContent = document.getElementById(elementId);
    if (!printContent) return;

    const isPeriodReport = elementId === 'print-period-report';
    const iframe = document.createElement('iframe');
    iframe.title = 'Report print preview';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const printWindow = iframe.contentWindow;
    if (!printWindow) {
      iframe.remove();
      return;
    }

    const doc = printWindow.document;
    doc.open();
    doc.write(`
      <!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8">
          <title>${isPeriodReport ? 'Sales Report' : 'Closing Report'}</title>
          <style>
            @page { size: ${isPeriodReport ? 'A4' : 'auto'}; margin: ${isPeriodReport ? '12mm' : '0'}; }
            body { margin: 0; font-family: Lato, sans-serif; color: black; }
            .report-content {
              box-sizing: border-box;
              width: ${isPeriodReport ? '100%' : '80mm'};
              padding: ${isPeriodReport ? '0' : '10px'};
              font-size: 12px;
            }
            .flex { display: flex; justify-content: space-between; gap: 8px; }
            .text-center { text-align: center; }
            .font-bold { font-weight: 700; }
            .whitespace-pre-wrap { white-space: pre-wrap; }
          </style>
        </head>
        <body><div class="report-content"></div></body>
      </html>
    `);

    doc.querySelector('.report-content')?.append(
      ...Array.from(printContent.childNodes, (node) => doc.importNode(node, true)),
    );
    doc.close();

    printWindow.addEventListener('afterprint', () => iframe.remove(), { once: true });
    window.setTimeout(() => {
      printWindow.focus();
      printWindow.print();
    }, 100);
  }

  private errorMessage(error: unknown, fallback: string): string {
    if (typeof error === 'object'
      && error !== null
      && 'message' in error
      && typeof error.message === 'string'
      && error.message) {
      return error.message;
    }

    return fallback;
  }
}