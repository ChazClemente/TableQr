import { INVENTORY_NAV, StaffLayout } from '../../../components/admin-layout/admin-layout';
import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  InventoryStore,
  POLineItem,
  POStatus,
  ReceiveEntry,
  VarianceResult,
} from '../../../store/inventory-store';

type Tab = 'active' | 'received' | 'new';

interface StatusStyle {
  bg: string;
  text: string;
  border: string;
  label: string;
}

@Component({
  selector: 'app-purchase-orders',
  standalone: true,
  imports: [StaffLayout, FormsModule, DatePipe, DecimalPipe],
  templateUrl: './purchase-orders.html',
  styleUrl: './purchase-orders.css',
})
export class PurchaseOrders {
  nav = INVENTORY_NAV;
  private inv = inject(InventoryStore);

  readonly suppliers = this.inv.suppliers();
  readonly ingredients = this.inv.ingredients;
  readonly purchaseOrders = this.inv.purchaseOrders;

  readonly STATUS_STYLE: Record<POStatus, StatusStyle> = {
    Draft:    { bg: '#9B7B5A18', text: '#9B7B5A', border: '#9B7B5A40', label: 'Draft' },
    Sent:     { bg: '#4A7C5920', text: '#4A7C59', border: '#4A7C5950', label: 'Sent to Supplier' },
    Partial:  { bg: '#D4A84320', text: '#8B6914', border: '#D4A84350', label: 'Partially Received' },
    Received: { bg: '#7A3B1E15', text: '#7A3B1E', border: '#7A3B1E40', label: 'Fully Received' },
  };

  readonly tab = signal<Tab>('active');

  readonly active = computed(() => this.purchaseOrders().filter((p) => p.status !== 'Received'));
  readonly completed = computed(() => this.purchaseOrders().filter((p) => p.status === 'Received'));
  readonly shown = computed(() => (this.tab() === 'active' ? this.active() : this.completed()));

  // ---------- New PO form ----------
  readonly supplierId = signal(this.suppliers[0].id);
  readonly expectedAt = signal('');
  readonly notes = signal('');
  readonly lines = signal<POLineItem[]>([this.blankLine()]);
  readonly poCreated = signal(false);
  readonly formError = signal('');

  readonly lineTotal = computed(() =>
    this.lines().reduce((s, l) => s + l.orderedQty * l.unitCost, 0)
  );

  // ---------- Receive modal ----------
  readonly receivingId = signal<string | null>(null);
  readonly receivedQtys = signal<number[]>([]);
  /** Pre-delivery physical count per line (null = not counted). */
  readonly physicalCounts = signal<(number | null)[]>([]);
  /** Set after confirming; switches the modal to the results view. */
  readonly receiveResults = signal<VarianceResult[] | null>(null);

  readonly receivingPO = computed(() =>
    this.purchaseOrders().find((p) => p.id === this.receivingId()) ?? null
  );

  readonly flaggedCount = computed(
    () => (this.receiveResults() ?? []).filter((r) => r.flagged).length
  );

  // ---------- Supplier-aware helpers ----------
  /** Only ingredients supplied by the selected supplier. */
  readonly supplierIngredients = computed(() =>
    this.ingredients().filter((i) => i.supplierId === this.supplierId())
  );

  /** Ingredient ids that are already on an open PO with quantity still pending. */
  private readonly onOrderIds = computed(
    () =>
      new Set(
        this.purchaseOrders()
          .filter((p) => p.status !== 'Received')
          .flatMap((p) =>
            p.lineItems.filter((l) => l.receivedQty < l.orderedQty).map((l) => l.ingredientId)
          )
      )
  );

  /** Low-stock items of the selected supplier that are not yet on order. */
  readonly reorderSuggestions = computed(() =>
    this.supplierIngredients().filter(
      (i) => i.currentStock <= i.reorderPoint && !this.onOrderIds().has(i.id)
    )
  );

  private toInputDate(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  /** Earliest possible delivery: today + lead time, moved to the next delivery day. */
  private dateFromLeadDays(supplierId: string): string {
    const s = this.suppliers.find((x) => x.id === supplierId);
    const d = new Date();
    d.setDate(d.getDate() + (s?.leadDays ?? 0));
    const days = s?.deliveryDays;
    if (days?.length) {
      while (!days.includes(d.getDay())) d.setDate(d.getDate() + 1);
    }
    return this.toInputDate(d);
  }

  readonly earliestDate = computed(() => this.dateFromLeadDays(this.supplierId()));

  readonly deliveryHint = computed(() => {
    const s = this.suppliers.find((x) => x.id === this.supplierId());
    if (!s) return '';
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    let hint = ``;
    if (s.deliveryDays?.length) {
      hint += ` Delivers: ${s.deliveryDays.map((d) => names[d]).join(', ')}`;
    }
    const done = this.purchaseOrders().filter(
      (p) => p.supplierId === s.id && p.status === 'Received' && p.receivedAt
    );
    if (done.length) {
      const avg =
        done.reduce((sum, p) => sum + (p.receivedAt!.getTime() - p.createdAt.getTime()) / 86400000, 0) /
        done.length;
      hint += ` `;
    }
    return hint;
  });

  onSupplierChange(id: string) {
    this.supplierId.set(id);
    this.lines.set([this.blankLine()]);
    this.formError.set('');
  }

  suggestReorder() {
    const items = this.reorderSuggestions();
    if (!items.length) {
      this.formError.set('No low-stock items to reorder for this supplier.');
      return;
    }
    this.formError.set('');
    this.lines.set(
      items.map((i) => ({
        ingredientId: i.id,
        orderedQty: i.reorderQty,
        receivedQty: 0,
        unitCost: i.unitCost,
      }))
    );
  }

  // ---------- Status workflow ----------
  /** PO waiting for "Mark as Sent" confirmation (drives the send modal). */
  readonly sendingId = signal<string | null>(null);
  readonly sendError = signal('');

  readonly sendingPO = computed(() =>
    this.purchaseOrders().find((p) => p.id === this.sendingId()) ?? null
  );

  readonly todayDate = computed(() => this.toInputDate(new Date()));

  readonly copied = signal(false);

  supplierEmail(id: string): string {
    return this.suppliers.find((s) => s.id === id)?.email?.trim() ?? '';
  }

  supplierContact(id: string): string {
    return this.suppliers.find((s) => s.id === id)?.contact?.trim() ?? '';
  }

  /** Ready-to-send PO message (for Viber / Messenger / SMS / email). */
  readonly sendMessage = computed(() => {
    const po = this.sendingPO();
    if (!po) return '';
    const lines = po.lineItems.map((l) => {
      const ing = this.getIng(l.ingredientId);
      return `- ${ing?.name ?? l.ingredientId}: ${l.orderedQty} ${ing?.uom ?? ''}`.trimEnd();
    });
    return [
      `Hello ${this.supplierName(po.supplierId)}, this is Kainan Kay Aling Nene.`,
      `Purchase Order ${po.id}:`,
      ...lines,
      `Total: PHP ${po.total.toFixed(2)}`,
      ...(po.notes ? [`Notes: ${po.notes}`] : []),
      'Please confirm the delivery date. Thank you!',
    ].join('\n');
  });

  mailtoLink(): string {
    const po = this.sendingPO();
    if (!po) return '';
    return `mailto:${this.supplierEmail(po.supplierId)}?subject=${encodeURIComponent(
      `Purchase Order ${po.id}`
    )}&body=${encodeURIComponent(this.sendMessage())}`;
  }

  async copyMessage() {
    try {
      await navigator.clipboard.writeText(this.sendMessage());
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 1500);
    } catch {
      this.sendError.set('Could not copy. Select the message and copy it manually.');
    }
  }

  markSent(poId: string) {
    this.sendError.set('');
    this.copied.set(false);
    this.sendingId.set(poId);
  }

  confirmSend() {
    const id = this.sendingId();
    if (id) this.inv.markPOSent(id);
    this.sendingId.set(null);
  }

  closeSend() {
    this.sendingId.set(null);
  }

  // ---------- Update delivery date (after the supplier replies) ----------
  readonly dateEditId = signal<string | null>(null);
  readonly dateEditValue = signal('');
  readonly dateEditError = signal('');

  readonly dateEditPO = computed(() =>
    this.purchaseOrders().find((p) => p.id === this.dateEditId()) ?? null
  );

  openDateEdit(poId: string) {
    const po = this.purchaseOrders().find((p) => p.id === poId);
    if (!po) return;
    this.dateEditValue.set(this.toInputDate(po.expectedAt));
    this.dateEditError.set('');
    this.dateEditId.set(poId);
  }

  saveDate() {
    const id = this.dateEditId();
    const date = this.dateEditValue();
    if (!id) return;
    if (!date) {
      this.dateEditError.set('Please choose the delivery date the supplier gave.');
      return;
    }
    if (date < this.todayDate()) {
      this.dateEditError.set('Delivery date cannot be in the past.');
      return;
    }
    this.inv.setPOExpectedDate(id, new Date(`${date}T00:00:00`));
    this.dateEditId.set(null);
  }

  closeDateEdit() {
    this.dateEditId.set(null);
  }

  /** PO waiting for cancel confirmation (drives the cancel modal). */
  readonly cancelingId = signal<string | null>(null);

  readonly cancelingPO = computed(() =>
    this.purchaseOrders().find((p) => p.id === this.cancelingId()) ?? null
  );

  cancelPO(poId: string) {
    this.cancelingId.set(poId);
  }

  confirmCancel() {
    const id = this.cancelingId();
    if (id) this.inv.cancelPO(id);
    this.cancelingId.set(null);
  }

  closeCancel() {
    this.cancelingId.set(null);
  }

  // ---------- PDF export ----------
  async exportPDF(poId: string) {
    const po = this.purchaseOrders().find((p) => p.id === poId);
    if (!po) return;
    const { jsPDF } = await import('jspdf');
    const { autoTable } = await import('jspdf-autotable');

    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text(`Purchase Order ${po.id}`, 14, 18);
    doc.setFontSize(10);
    doc.text(`Supplier: ${this.supplierName(po.supplierId)}`, 14, 26);
    doc.text(
      `Created: ${po.createdAt.toLocaleDateString()}   Expected: ${po.expectedAt.toLocaleDateString()}`,
      14,
      32
    );
    doc.text(`Status: ${po.status}`, 14, 38);

    autoTable(doc, {
      startY: 44,
      head: [['Ingredient', 'Qty', 'Unit', 'Unit Cost', 'Subtotal']],
      body: po.lineItems.map((l) => {
        const ing = this.getIng(l.ingredientId);
        return [
          ing?.name ?? l.ingredientId,
          String(l.orderedQty),
          ing?.uom ?? '',
          `PHP ${l.unitCost.toFixed(2)}`,
          `PHP ${(l.orderedQty * l.unitCost).toFixed(2)}`,
        ];
      }),
      headStyles: { fillColor: [122, 59, 30] },
    });

    const y = ((doc as any).lastAutoTable?.finalY ?? 60) + 8;
    doc.setFontSize(11);
    doc.text(`Total: PHP ${po.total.toFixed(2)}`, 14, y);
    if (po.notes) {
      doc.setFontSize(10);
      doc.text(`Notes: ${po.notes}`, 14, y + 7);
    }
    doc.save(`${po.id}.pdf`);
  }

  private blankLine(): POLineItem {
    return { ingredientId: '', orderedQty: 0, receivedQty: 0, unitCost: 0 };
  }

  // ---------- Helpers ----------
  getIng(id: string) {
    return this.ingredients().find((i) => i.id === id);
  }

  supplierName(id: string): string {
    return this.suppliers.find((s) => s.id === id)?.name ?? id;
  }

  style(s: POStatus): StatusStyle {
    return this.STATUS_STYLE[s];
  }

  resultFor(lineIndex: number): VarianceResult | undefined {
    return this.receiveResults()?.find((r) => r.lineIndex === lineIndex);
  }

  // ---------- Form handlers ----------
  addLine() {
    this.lines.update((l) => [...l, this.blankLine()]);
  }

  removeLine(i: number) {
    this.lines.update((l) => l.filter((_, idx) => idx !== i));
  }

  updateLine(i: number, field: keyof POLineItem, val: string | number | null) {
    this.lines.update((list) =>
      list.map((ln, idx) => {
        if (idx !== i) return ln;
        const updated: POLineItem = {
          ...ln,
          [field]: field === 'ingredientId' ? String(val ?? '') : Number(val) || 0,
        };
        if (field === 'ingredientId') {
          const ing = this.getIng(String(val));
          if (ing) updated.unitCost = ing.unitCost;
        }
        return updated;
      })
    );
  }

  handleCreate() {
    const valid = this.lines().filter((l) => l.ingredientId && l.orderedQty > 0);
    if (!valid.length) {
      this.formError.set('Add at least one ingredient with a quantity.');
      return;
    }
    this.formError.set('');

    this.inv.createPO(
      this.supplierId(),
      valid,
      new Date(`${this.earliestDate()}T00:00:00`),
      this.notes().trim() || undefined
    );

    this.poCreated.set(true);
    this.lines.set([this.blankLine()]);
    this.notes.set('');

    setTimeout(() => {
      this.poCreated.set(false);
      this.tab.set('active');
    }, 1200);
  }

  // ---------- Receive handlers ----------
  openReceive(poId: string) {
    const po = this.purchaseOrders().find((p) => p.id === poId);
    if (!po) return;
    this.receiveResults.set(null);
    this.receivingId.set(poId);
    this.receivedQtys.set(po.lineItems.map((l) => Math.max(0, l.orderedQty - l.receivedQty)));
    this.physicalCounts.set(po.lineItems.map(() => null));
  }

  setReceived(i: number, val: string | number | null) {
    this.receivedQtys.update((arr) => arr.map((q, idx) => (idx === i ? Number(val) || 0 : q)));
  }

  setPhysical(i: number, val: string | number | null) {
    const n = val === null || val === '' ? null : Number(val);
    const ok = n !== null && Number.isFinite(n) && n >= 0;
    this.physicalCounts.update((arr) => arr.map((v, idx) => (idx === i ? (ok ? n : null) : v)));
  }

  closeReceive() {
    this.receivingId.set(null);
    this.receiveResults.set(null);
  }

  handleReceive() {
    const id = this.receivingId();
    if (!id) return;
    const entries: ReceiveEntry[] = this.receivedQtys().map((qty, i) => ({
      qty,
      physicalCount: this.physicalCounts()[i] ?? null,
    }));
    this.receiveResults.set(this.inv.receivePOWithCount(id, entries));
  }
}