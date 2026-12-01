import { INVENTORY_NAV, StaffLayout } from '../../../components/admin-layout/admin-layout';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  InventoryStore,
  Ingredient,
  IngredientCategory,
  StockStatus,
} from '../../../store/inventory-store';
import { SupabaseService } from '../../../store/supabase.service';

interface StatusStyle {
  bg: string;
  text: string;
  border: string;
  bar: string;
  label: string;
}

interface DraftLine {
  ingredientId: string;
  supplierId: string;
  qty: number;
  include: boolean;
}

interface DraftLineView extends DraftLine {
  ing: Ingredient;
  status: StockStatus;
  need: number;
  subtotal: number;
}

interface DraftGroup {
  supplierId: string;
  supplierName: string;
  lines: DraftLineView[];
  count: number;
  total: number;
}

interface CreatedPO {
  id: string;
  supplier: string;
  lines: number;
  total: number;
}

/** The open purchase order that is already covering an ingredient. */
interface OpenPO {
  id: string;
  expectedAt: Date | null;
}

const REFRESH_MS = 30_000;

@Component({
  selector: 'app-stock-monitor',
  standalone: true,
  imports: [StaffLayout, FormsModule, RouterLink],
  templateUrl: './stock-monitor.html',
})
export class StockMonitor {
  nav = INVENTORY_NAV;
  private inv = inject(InventoryStore);
  private db = inject(SupabaseService).client;

  readonly ingredients = this.inv.ingredients;
  readonly suppliers = this.inv.suppliers;

  readonly FILTERS: (StockStatus | 'All')[] = ['All', 'Good', 'Low', 'Critical'];

  readonly CATEGORIES: IngredientCategory[] = [
    'Proteins', 'Produce', 'Dry Goods',
    'Condiments & Seasonings', 'Dairy & Eggs', 'Packaging',
  ];

  readonly CAT_EMOJI: Record<IngredientCategory, string> = {
    'Proteins': '🥩', 'Produce': '🥬', 'Dry Goods': '🌾',
    'Condiments & Seasonings': '🧂', 'Dairy & Eggs': '🥚', 'Packaging': '📦',
  };

  readonly STATUS_STYLE: Record<StockStatus, StatusStyle> = {
    Good:     { bg: '#4A7C5918', text: '#4A7C59', border: '#4A7C5940', bar: '#4A7C59', label: '✓ In stock' },
    Low:      { bg: '#D4A84320', text: '#8B6914', border: '#D4A84350', bar: '#D4A843', label: '⚠ Running low' },
    Critical: { bg: '#C0392B18', text: '#C0392B', border: '#C0392B40', bar: '#C0392B', label: '🔴 Almost out' },
  };

  /** Plain-language names for the filter tabs and small badges. */
  readonly STATUS_NAME: Record<StockStatus | 'All', string> = {
    All: 'All',
    Good: 'Plenty',
    Low: 'Running low',
    Critical: 'Almost out',
  };

  // ─── Auto refresh (live when the database allows it, plus a 30-second backup) ───
  readonly refreshing = signal(false);
  readonly lastUpdated = signal<Date>(new Date());
  private refreshAgain = false;
  private refreshSoon: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // Backup: reload every 30 seconds while the page is open and visible.
    const timer = setInterval(() => {
      if (!document.hidden) this.refresh();
    }, REFRESH_MS);

    // Live: reload shortly after any ingredient changes (needs Realtime enabled on the table).
    const channel = this.db
      .channel('stock-monitor')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ingredients' }, () =>
        this.queueRefresh()
      )
      .subscribe();

    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      if (this.refreshSoon) clearTimeout(this.refreshSoon);
      this.db.removeChannel(channel);
    });
  }

  /** One order can change several ingredients at once, so wait a moment and reload once. */
  private queueRefresh() {
    if (this.refreshSoon) clearTimeout(this.refreshSoon);
    this.refreshSoon = setTimeout(() => this.refresh(), 600);
  }

  async refresh() {
    if (this.refreshing()) {
      this.refreshAgain = true; // a change arrived mid-reload, so reload once more afterwards
      return;
    }
    this.refreshing.set(true);
    try {
      await this.inv.loadIngredients();
      this.lastUpdated.set(new Date());
    } finally {
      this.refreshing.set(false);
      if (this.refreshAgain) {
        this.refreshAgain = false;
        this.refresh();
      }
    }
  }

  readonly search = signal('');
  readonly filterStatus = signal<StockStatus | 'All'>('All');
  readonly filterCat = signal('All');
  readonly filterSupplier = signal('All');

  readonly baseFiltered = computed(() => {
    const q = this.search().trim().toLowerCase();
    const cat = this.filterCat();
    const sup = this.filterSupplier();
    return this.ingredients().filter(
      (i) =>
        (cat === 'All' || i.category === cat) &&
        (sup === 'All' || i.supplierId === sup) &&
        (!q || i.name.toLowerCase().includes(q) || i.id.toLowerCase().includes(q))
    );
  });

  /** Urgency order: Almost out first, then Running low, then Plenty. */
  private rank(i: Ingredient): number {
    const s = this.status(i);
    return s === 'Critical' ? 0 : s === 'Low' ? 1 : 2;
  }

  /** Cards shown on screen, most urgent first. Within a group, the emptiest comes first. */
  readonly visible = computed(() =>
    this.baseFiltered()
      .filter((i) => this.filterStatus() === 'All' || this.status(i) === this.filterStatus())
      .sort(
        (a, b) =>
          this.rank(a) - this.rank(b) ||
          this.pctOfReorder(a) - this.pctOfReorder(b) ||
          a.name.localeCompare(b.name)
      )
  );

  readonly filtersActive = computed(
    () =>
      this.search().trim() !== '' ||
      this.filterCat() !== 'All' ||
      this.filterSupplier() !== 'All' ||
      this.filterStatus() !== 'All'
  );

  countFor(f: StockStatus | 'All'): number {
    const list = this.baseFiltered();
    return f === 'All' ? list.length : list.filter((i) => this.status(i) === f).length;
  }

  clearFilters() {
    this.search.set('');
    this.filterCat.set('All');
    this.filterSupplier.set('All');
    this.filterStatus.set('All');
  }

  names(list: Ingredient[]): string {
    return list.map((i) => i.name).join(' · ');
  }

  readonly openPOByIngredient = computed(() => {
    const map = new Map<string, OpenPO>();
    for (const po of this.inv.purchaseOrders()) {
      if (po.status === 'Received') continue;
      for (const l of po.lineItems) {
        if (l.receivedQty < l.orderedQty && !map.has(l.ingredientId)) {
          const d = po.expectedAt ? new Date(po.expectedAt) : null;
          map.set(l.ingredientId, {
            id: po.id,
            expectedAt: d && !isNaN(d.getTime()) ? d : null,
          });
        }
      }
    }
    return map;
  });

  /** How many ingredients are covered by an open purchase order. */
  readonly onOrderCount = computed(() => this.openPOByIngredient().size);

  readonly suggestions = computed(() =>
    this.ingredients()
      .filter((i) => this.status(i) !== 'Good' && !this.openPOByIngredient().has(i.id))
      .sort((a, b) => this.rank(a) - this.rank(b) || this.pctOfReorder(a) - this.pctOfReorder(b))
  );

  readonly alreadyOrdered = computed(
    () =>
      this.ingredients().filter(
        (i) => this.status(i) !== 'Good' && this.openPOByIngredient().has(i.id)
      ).length
  );

  onOrder(id: string): OpenPO | undefined {
    return this.openPOByIngredient().get(id);
  }

  /** Is the open order past its expected delivery day? */
  isLate(po: OpenPO): boolean {
    if (!po.expectedAt) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const due = new Date(po.expectedAt);
    due.setHours(0, 0, 0, 0);
    return due < today;
  }

  /** Short delivery note for the card, e.g. "arrives Dec 3". */
  arrivesText(po: OpenPO): string {
    if (!po.expectedAt) return '';
    const label = po.expectedAt.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
    if (this.isLate(po)) return `late, was due ${label}`;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const due = new Date(po.expectedAt);
    due.setHours(0, 0, 0, 0);
    return due.getTime() === today.getTime() ? 'arrives today' : `arrives ${label}`;
  }

  suggestedQty(i: Ingredient): number {
    return Math.max(i.reorderQty, Math.ceil(this.need(i) * 10) / 10);
  }

  // ─── Review & confirm window ───
  readonly reviewOpen = signal(false);
  readonly draft = signal<DraftLine[]>([]);
  readonly dates = signal<Record<string, string>>({});
  readonly reviewError = signal('');
  readonly created = signal<CreatedPO[] | null>(null);
  readonly minDate = this.isoDate(0);

  /** When set, the review window only contains this one ingredient. */
  readonly reviewFocus = signal<string | null>(null);
  readonly reviewFocusName = computed(() => {
    const id = this.reviewFocus();
    return id ? this.getIng(id)?.name ?? null : null;
  });

  readonly groups = computed<DraftGroup[]>(() => {
    const by = new Map<string, DraftLineView[]>();
    for (const l of this.draft()) {
      const ing = this.getIng(l.ingredientId);
      if (!ing) continue;
      const view: DraftLineView = {
        ...l,
        ing,
        status: this.status(ing),
        need: this.need(ing),
        subtotal: l.include ? l.qty * ing.unitCost : 0,
      };
      by.set(l.supplierId, [...(by.get(l.supplierId) ?? []), view]);
    }
    return [...by].map(([supplierId, lines]) => ({
      supplierId,
      supplierName: this.supplierFullName(supplierId),
      lines,
      count: lines.filter((l) => l.include && l.qty > 0).length,
      total: lines.reduce((s, l) => s + l.subtotal, 0),
    }));
  });

  readonly selectedCount = computed(() => this.groups().reduce((s, g) => s + g.count, 0));
  readonly selectedGroups = computed(() => this.groups().filter((g) => g.count > 0).length);
  readonly grandTotal = computed(() => this.groups().reduce((s, g) => s + g.total, 0));

  /**
   * Open the review window.
   *  - openReview()        → every ingredient that needs reordering
   *  - openReview('ING-1') → just that one ingredient (the card's "Order this" button)
   */
  openReview(onlyId?: string) {
    const source = onlyId
      ? this.suggestions().filter((i) => i.id === onlyId)
      : this.suggestions();

    const lines = source.map<DraftLine>((i) => ({
      ingredientId: i.id,
      supplierId: i.supplierId,
      qty: this.suggestedQty(i),
      include: true,
    }));
    const dates: Record<string, string> = {};
    for (const l of lines) dates[l.supplierId] = this.isoDate(2);

    this.draft.set(lines);
    this.dates.set(dates);
    this.reviewError.set('');
    this.created.set(null);
    this.reviewFocus.set(onlyId ?? null);
    this.reviewOpen.set(true);
  }

  closeReview() {
    this.reviewOpen.set(false);
    this.created.set(null);
    this.reviewFocus.set(null);
  }

  setInclude(ingId: string, value: boolean) {
    this.draft.update((d) => d.map((l) => (l.ingredientId === ingId ? { ...l, include: !!value } : l)));
  }

  setQty(ingId: string, value: string | number | null) {
    const n = Math.max(0, Number(value) || 0);
    this.draft.update((d) => d.map((l) => (l.ingredientId === ingId ? { ...l, qty: n } : l)));
  }

  setDate(supplierId: string, value: string) {
    this.dates.update((d) => ({ ...d, [supplierId]: value }));
  }

  confirmOrders() {
    const chosen = this.groups().filter((g) => g.count > 0);
    if (!chosen.length) {
      this.reviewError.set('Tick at least one ingredient and enter how much to order.');
      return;
    }
    for (const g of chosen) {
      if (!this.dates()[g.supplierId]) {
        this.reviewError.set(`Pick a delivery date for ${g.supplierName}.`);
        return;
      }
    }
    this.reviewError.set('');

    const result: CreatedPO[] = [];
    for (const g of chosen) {
      const lines = g.lines
        .filter((l) => l.include && l.qty > 0)
        .map((l) => ({
          ingredientId: l.ingredientId,
          orderedQty: l.qty,
          receivedQty: 0,
          unitCost: l.ing.unitCost,
        }));
      const po = this.inv.createPO(
        g.supplierId,
        lines,
        new Date(this.dates()[g.supplierId]),
        'Reorder suggested by Stock Monitor and confirmed by staff'
      );
      result.push({ id: po.id, supplier: g.supplierName, lines: lines.length, total: po.total });
    }
    this.created.set(result);
  }

  getIng(id: string) {
    return this.ingredients().find((i) => i.id === id);
  }

  status(ing: Ingredient): StockStatus {
    return this.inv.stockStatus(ing);
  }

  style(s: StockStatus): StatusStyle {
    return this.STATUS_STYLE[s];
  }

  supplierName(id: string): string {
    return this.suppliers().find((s) => s.id === id)?.name.split(' ')[0] ?? '—';
  }

  supplierFullName(id: string): string {
    return this.suppliers().find((s) => s.id === id)?.name ?? id;
  }

  // ─── Progress bar math ───
  private scale(ing: Ingredient): number {
    // The bar always scales to 2x the reorder point,
    // so the markers and the bar never break.
    return ing.reorderPoint * 2 || 1;
  }

  barPct(ing: Ingredient): number {
    return Math.min(100, (ing.currentStock / this.scale(ing)) * 100);
  }

  safetyPct(ing: Ingredient): number {
    return (ing.safetyStock / this.scale(ing)) * 100;
  }

  reorderPct(ing: Ingredient): number {
    return (ing.reorderPoint / this.scale(ing)) * 100;
  }

  pctOfReorder(ing: Ingredient): number {
    return (ing.currentStock / (ing.reorderPoint || 1)) * 100;
  }

  need(ing: Ingredient): number {
    return Math.max(0, ing.reorderPoint - ing.currentStock);
  }

  /** Removes floating-point noise, e.g. 2.3000000000000003 → 2.3 */
  fmt(n: number): string {
    return Number(Number(n).toFixed(2)).toString();
  }

  /** Short line next to the big number. Empty when stock is healthy (the badge already says so). */
  stockStatusText(ing: Ingredient): string {
    if (this.status(ing) === 'Good') return '';
    if (ing.currentStock <= 0) return 'Out of stock';
    return `Only ${this.fmt(ing.currentStock)} ${ing.uom} left`;
  }

  private isoDate(offsetDays: number): string {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }
}