import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { INVENTORY_NAV, StaffLayout } from '../../../components/admin-layout/admin-layout';
import { NumPipe } from '../../../shared/num.pipe';
import {
  InventoryStore, stockStatus, suppliers,
  type AdjustmentReason, type Ingredient, type IngredientCategory, type StockStatus, type UOM,
} from '../../../store/inventory-store';

const CATEGORIES: IngredientCategory[] = ['Proteins', 'Produce', 'Dry Goods', 'Condiments & Seasonings', 'Dairy & Eggs', 'Packaging'];
const UOMS: UOM[] = ['kg', 'g', 'L', 'mL', 'pcs', 'pack', 'tray', 'bundle'];
const CAT_EMOJI: Record<IngredientCategory, string> = {
  'Proteins': '🥩', 'Produce': '🥬', 'Dry Goods': '🌾',
  'Condiments & Seasonings': '🧂', 'Dairy & Eggs': '🥚', 'Packaging': '📦',
};

const BLANK: Omit<Ingredient, 'id'> = {
  name: '', category: 'Produce', uom: 'kg', unitCost: 0,
  supplierId: suppliers[0].id, currentStock: 0, 
  safetyStock: 0, reorderPoint: 0, reorderQty: 0, // Added missing fields
};

const STATUS_COLOR: Record<StockStatus, { bg: string; text: string; border: string }> = {
  Good:     { bg: '#4A7C5918', text: '#4A7C59', border: '#4A7C5940' },
  Low:      { bg: '#D4A84320', text: '#8B6914', border: '#D4A84350' },
  Critical: { bg: '#C0392B18', text: '#C0392B', border: '#C0392B40' },
};

@Component({
  selector: 'app-ingredient-master',
  imports: [StaffLayout, FormsModule, NumPipe],
  templateUrl: './ingredient-master.html',
})
export class IngredientMaster {
  private inventory = inject(InventoryStore);
  
  nav = INVENTORY_NAV;
  categories = CATEGORIES;
  uoms = UOMS;
  catEmoji = CAT_EMOJI;
  suppliers = suppliers;
  statusColor = STATUS_COLOR;
  statuses: StockStatus[] = ['Good', 'Low', 'Critical'];
  stockStatus = stockStatus;

  filterCat: IngredientCategory | 'All' = 'All';
  statusFilter: StockStatus | 'All' = 'All';
  errors: Record<string, string> = {};

  // Stock adjustment
  reasons: AdjustmentReason[] = ['Waste', 'Spoilage', 'Count correction', 'Other'];
  adjustIng: Ingredient | null = null;
  adjustNewStock: number | null = null;
  adjustReason: AdjustmentReason = 'Count correction';
  adjustNote = '';
  adjustError = '';
  historyIng: Ingredient | null = null;
  search = '';
  editId: string | null = null;
  nextId: string = ''; // For new items
  form: Omit<Ingredient, 'id'> = { ...BLANK };
  showForm = false;

  get ingredients() { return this.inventory.ingredients(); }

  get visible() {
    return this.ingredients.filter(i => {
      const matchCat = this.filterCat === 'All' || i.category === this.filterCat;
      const matchSearch = !this.search || i.name.toLowerCase().includes(this.search.toLowerCase());
      const matchStatus = this.statusFilter === 'All' || stockStatus(i) === this.statusFilter;
      return matchCat && matchSearch && matchStatus;
    });
  }

  toggleStatus(s: StockStatus) {
    this.statusFilter = this.statusFilter === s ? 'All' : s;
  }

  count(s: StockStatus) { return this.ingredients.filter(i => stockStatus(i) === s).length; }
  supplierShort(id: string) { return suppliers.find(s => s.id === id)?.name.split(' ')[0]; }

  openNew() {
    this.editId = null;
    this.form = { ...BLANK };
    this.errors = {};
    
    // Auto-generate the next ID ahead of time
    const maxId = this.ingredients.reduce((max, ing) => {
      const num = parseInt(ing.id.replace('ING-', ''), 10);
      return isNaN(num) ? max : Math.max(max, num);
    }, 0);
    this.nextId = `ING-${String(maxId + 1).padStart(2, '0')}`;
    
    this.showForm = true;
  }

  openEdit(ing: Ingredient) {
    this.editId = ing.id;
    this.nextId = ing.id;
    const { id: _id, ...rest } = ing;
    this.form = { ...rest };
    this.errors = {};
    this.showForm = true;
  }

  validate(): boolean {
    const f = this.form;
    const e: Record<string, string> = {};
    const name = (f.name ?? '').trim();
    if (!name) e['name'] = 'Please enter an ingredient name.';
    else if (this.ingredients.some(i => i.id !== this.editId && i.name.trim().toLowerCase() === name.toLowerCase())) {
      e['name'] = 'An ingredient with this name already exists.';
    }
    if (!(Number(f.unitCost) > 0)) e['unitCost'] = 'Unit cost must be greater than 0.';
    if (f.currentStock === null || !(Number(f.currentStock) >= 0)) e['currentStock'] = 'Stock cannot be negative.';
    if (f.safetyStock === null || !(Number(f.safetyStock) >= 0)) e['safetyStock'] = 'Must be 0 or more.';
    if (f.reorderPoint === null || !(Number(f.reorderPoint) >= 0)) e['reorderPoint'] = 'Must be 0 or more.';
    else if (Number(f.reorderPoint) < Number(f.safetyStock)) {
      e['reorderPoint'] = 'Reorder point must be at least the safety stock.';
    }
    if (!(Number(f.reorderQty) > 0)) e['reorderQty'] = 'Reorder quantity must be greater than 0.';
    this.errors = e;
    return Object.keys(e).length === 0;
  }

  async handleSave() {
    if (!this.validate()) return;
    this.form.name = this.form.name.trim();
    const id = this.editId || this.nextId;
    // When editing, stock is changed only through "Adjust Stock", so keep the latest stored value.
    const latest = this.editId ? this.ingredients.find(i => i.id === this.editId)?.currentStock : undefined;
    await this.inventory.saveIngredient({
      id,
      ...this.form,
      ...(latest !== undefined ? { currentStock: latest } : {}),
    });
    this.showForm = false;
  }

  // ---------- Stock adjustment ----------
  openAdjust(ing: Ingredient) {
    this.adjustIng = ing;
    this.adjustNewStock = ing.currentStock;
    this.adjustReason = 'Count correction';
    this.adjustNote = '';
    this.adjustError = '';
  }

  get adjustDelta(): number {
    if (!this.adjustIng || this.adjustNewStock === null) return 0;
    return Number(this.adjustNewStock) - this.adjustIng.currentStock;
  }

  async saveAdjust() {
    const ing = this.adjustIng;
    if (!ing) return;
    const next = Number(this.adjustNewStock);
    if (this.adjustNewStock === null || isNaN(next) || next < 0) {
      this.adjustError = 'Enter a valid stock quantity (0 or more).';
      return;
    }
    if (next === ing.currentStock) {
      this.adjustError = 'The new stock is the same as the current stock.';
      return;
    }
    if (this.adjustReason === 'Other' && !this.adjustNote.trim()) {
      this.adjustError = 'Please add a note when the reason is "Other".';
      return;
    }
   try {
  await this.inventory.adjustStock(ing.id, next, this.adjustReason, this.adjustNote.trim());
  this.adjustIng = null;
} catch (error) {
  this.adjustError = error instanceof Error ? error.message : 'Could not save the new stock.';
}
  }

  adjustmentsFor(ingredientId: string) {
    return this.inventory.stockAdjustments().filter(a => a.ingredientId === ingredientId);
  }

  // ---------- On order ----------
  /** Quantity still expected from Sent / Partial purchase orders. */
  onOrderFor(ingredientId: string): { qty: number; pos: string[] } | null {
    let qty = 0;
    const pos: string[] = [];
    for (const po of this.inventory.purchaseOrders()) {
      if (po.status !== 'Sent' && po.status !== 'Partial') continue;
      for (const line of po.lineItems) {
        if (line.ingredientId === ingredientId && line.receivedQty < line.orderedQty) {
          qty += line.orderedQty - line.receivedQty;
          if (!pos.includes(po.id)) pos.push(po.id);
        }
      }
    }
    return qty > 0 ? { qty, pos } : null;
  }

  closeOnBackdrop(e: MouseEvent) {
    if (e.target === e.currentTarget) this.showForm = false;
  }
}