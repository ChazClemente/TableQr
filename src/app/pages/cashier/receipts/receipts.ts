import { Component, computed, inject, signal, OnInit, OnDestroy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { CashierLayout } from '../../../components/cashier-layout/cashier-layout';
import { MiniCalendar } from '../../../components/mini-calendar/mini-calendar';
import { ReceiptView } from '../../../components/receipt-view/receipt-view';
import { CashierStore, type Transaction, type BillItem } from '../../../store/cashier-store';
import { NotificationStore } from '../../../store/notification-store';
import { effect } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { map } from 'rxjs';

@Component({
  selector: 'app-receipts',
  imports: [CashierLayout, MiniCalendar, ReceiptView, DatePipe],
  templateUrl: './receipts.html',
})
export class Receipts implements OnInit, OnDestroy {
  private store = inject(CashierStore);
  private notif = inject(NotificationStore);
  
  private refreshInterval: any;

  private route = inject(ActivatedRoute);
private receiptParam = toSignal(
  this.route.queryParamMap.pipe(map(p => p.get('receipt'))),
  { initialValue: this.route.snapshot.queryParamMap.get('receipt') },
);

  search = signal('');
  selectedId = signal<string | null>(null);
  filterDate = signal<string | null>(null);

  allTxns = computed(() => this.store.transactions());
  
  activeDates = computed(() => {
    const dates = new Set<string>();
    this.allTxns().forEach(t => {
      dates.add(t.settledAt.toLocaleDateString('en-CA'));
    });
    return dates;
  });

  

  selected = computed(() => this.filtered().find(t => t.id === this.selectedId()) ?? null);
  hasFilters = computed(() => !!this.search() || !!this.filterDate());

  filtered = computed(() => {
    const q = this.search().toLowerCase();
    const d = this.filterDate();

    const results = this.allTxns().filter(t => {
      if (d && t.settledAt.toLocaleDateString('en-CA') !== d) return false;

      if (!q) return true;
      if (t.id.toLowerCase().includes(q)) return true;
      if (t.paymentMethod.toLowerCase().includes(q)) return true;
      if (t.orderType.toLowerCase().includes(q)) return true;
      if (t.items.some(i => i.name.toLowerCase().includes(q))) return true;

      return false;
    });

    // Sort newest first
    return results.sort((a, b) => b.settledAt.getTime() - a.settledAt.getTime());
  });

  ngOnInit() {
  this.refreshInterval = setInterval(() => this.store.loadTransactions(), 5000);
}

constructor() {
  effect(() => {
    const id = this.receiptParam();
    if (!id) return;
    this.search.set('');
    this.filterDate.set(null); // otherwise the date filter can hide it
    this.selectedId.set(id);
  });
}

    // ─── REFUND STATE ───
  showRefundModal = signal(false);
  refundMode = signal<'full' | 'partial'>('full');
  refundQty = signal<Record<number, number>>({});
  refundReason = signal('');
  refundPin = signal('');
  refundError = signal('');
  processing = signal(false);

  refundAmount = computed(() => {
    const sel = this.selected();
    if (!sel) return 0;
    const left = sel.total - (sel.refundedAmount ?? 0);
    if (this.refundMode() === 'full') return Math.round(left * 100) / 100;

    const base = sel.items.reduce((s, i) => s + i.price * i.quantity, 0);
    const picked = sel.items.reduce((s, i, idx) => s + i.price * (this.refundQty()[idx] ?? 0), 0);
    const amt = base ? Math.round((sel.total * picked / base) * 100) / 100 : 0;
    return Math.min(left, amt);
  });

  ngOnDestroy() {
    if (this.refreshInterval) {
      clearInterval(this.refreshInterval);
    }
  }

  onSearch(e: Event) {
    this.search.set((e.target as HTMLInputElement).value);
  }

  clearSearch() {
    this.search.set('');
  }

  orderLabel(tx: Transaction) {
  return tx.orderType === 'take-out' ? `Take-Out #${tx.id}` : tx.orderType;
}

  onDateSelect(date: string | null) {
    this.filterDate.set(date);
  }

    // ─── REFUND ACTIONS ───
    remaining(item: BillItem) {
    if (item.served) return 0;   // served items can't be refunded
    return item.quantity - (item.refundedQty ?? 0);
  }

  hasServedItems = computed(() =>
    !!this.selected()?.items.some(i => i.served),
  );

  canRefund = computed(() => {
    const sel = this.selected();
    if (!sel || sel.billStatus === 'voided') return false;
    return sel.items.some(i => this.remaining(i) > 0);
  });

  openRefundModal() {
      this.refundMode.set(this.hasServedItems() ? 'partial' : 'full');
    this.refundQty.set({});
    this.refundReason.set('');
    this.refundPin.set('');
    this.refundError.set('');
    this.showRefundModal.set(true);
  }

  closeRefundModal() {
    this.showRefundModal.set(false);
  }

  changeQty(index: number, delta: number, max: number) {
    const current = this.refundQty()[index] ?? 0;
    const next = Math.min(max, Math.max(0, current + delta));
    this.refundQty.set({ ...this.refundQty(), [index]: next });
  }

  async confirmRefund() {
    const sel = this.selected();
    if (!sel) return;
    if (this.refundMode() === 'full' && this.hasServedItems()) {
      this.refundError.set('Some items were already served, so the whole order can’t be voided.');
      return;
    }
    if (sel.items.some((i, idx) => i.served && (this.refundQty()[idx] ?? 0) > 0)) {
      this.refundError.set('Served items can’t be refunded.');
      return;
    }

    if (this.refundPin() !== '1234') {
      this.refundError.set('Incorrect Manager PIN.');
      return;
    }
    if (!this.refundReason().trim()) {
      this.refundError.set('Please enter a reason.');
      return;
    }
    if (this.refundAmount() <= 0) {
      this.refundError.set('Select at least one item to refund.');
      return;
    }

    const base = sel.items.reduce((s, i) => s + i.price * i.quantity, 0);
    const items = sel.items
      .map((i, idx) => {
        const qty = this.refundMode() === 'full' ? this.remaining(i) : (this.refundQty()[idx] ?? 0);
        return {
          orderItemId: i.orderItemId!,
          quantity: qty,
          amount: Math.round((sel.total * i.price * qty / base) * 100) / 100,
        };
      })
      .filter(i => i.quantity > 0 && i.orderItemId != null);

    this.processing.set(true);
    try {
      await this.store.refundTransaction(sel, {
        type: this.refundMode(),
        items,
        amount: this.refundAmount(),
        reason: this.refundReason().trim(),
      });
      this.notif.show(`Receipt ${sel.id} has been refunded`, 'info', {
  key: `refund-${sel.id}-${Date.now()}`,
  link: `/cashier/receipts?receipt=${sel.id}`,
});
      this.closeRefundModal();
    } catch (e: any) {
      console.error(e);
      this.refundError.set(e?.message || 'Could not process refund.');
    } finally {
      this.processing.set(false);
    }
  }

  handlePrint() {
    // 1. Get the receipt element from the DOM
    const printContent = document.getElementById('print-receipt');
    if (!printContent) return;

    // 2. Create a hidden iframe
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc) return;

    // 3. Write ONLY the receipt HTML into the iframe
    doc.open();
    doc.write(`
      <html>
        <head>
          <title>Print Receipt</title>
          <style>
            /* Reset margins */
            body { 
              margin: 0; 
              padding: 0; 
              font-family: 'Lato', sans-serif; 
              background: white; 
              color: black; 
            }
            
            /* Ensure flex rows don't break */
            .flex { display: flex !important; justify-content: space-between !important; }
            
            /* FIX: size auto removes the giant blank space below the receipt */
            @page { 
              margin: 0; 
              size: auto; 
            }

            /* Force the wrapper to be exactly 80mm wide */
            body > div {
              width: 80mm !important;
              max-width: 80mm !important;
              padding: 5px !important;
              margin: 0 !important;
            }
          </style>
          <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;700&family=Lato:wght@400;700&display=swap" rel="stylesheet">
        </head>
        <body>
          <div>
            ${printContent.innerHTML}
          </div>
        </body>
      </html>
    `);
    doc.close();

    // 4. Trigger the print dialog
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      
      // 5. Clean up the iframe after printing
      setTimeout(() => {
        document.body.removeChild(iframe);
      }, 1000);
    }, 500);
  }
}