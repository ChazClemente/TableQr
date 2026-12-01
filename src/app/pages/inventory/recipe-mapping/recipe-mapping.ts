import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { INVENTORY_NAV, StaffLayout } from '../../../components/admin-layout/admin-layout';
import { MenuStore } from '../../../store/menu-store';
import { InventoryStore, type RecipeIngredient } from '../../../store/inventory-store';

@Component({
  selector: 'app-recipe-mapping',
  imports: [StaffLayout, FormsModule],
  templateUrl: './recipe-mapping.html',
})
export class RecipeMapping {
  private inventory = inject(InventoryStore);
  private menu = inject(MenuStore);
  private route = inject(ActivatedRoute);

  nav = INVENTORY_NAV;
  selectedMenuId: string = '';

  // NEW: Search and Filter state
  search = '';
  filterCat = 'All';
  categories = ['Soup', 'Dry Dishes', 'Pulutan', 'Sizzling', 'Noodles', 'Pancit sa Bilao', 'Sandwiches', 'Beverages', 'Rice', 'Native Dishes', 'Dishes', 'Toppings', 'Specialties', 'Fish', 'Desserts', 'Ulam'];

  constructor() {
    const requestedMenuId = this.route.snapshot.queryParamMap.get('menuItemId');
    if (requestedMenuId && this.menu.items().some(item => item.id === requestedMenuId)) {
      this.selectedMenuId = requestedMenuId;
    }
  }

  editLines: RecipeIngredient[] | null = null;
  editing = false;
  targetPct = 35;
  saveError = '';
  lineErrors: Record<number, string> = {};

  // NEW: Apply search and category filter
  get menuItems() {
    return this.menu.items().filter(item => {
      const matchSearch = !this.search || 
        item.name.toLowerCase().includes(this.search.toLowerCase()) || 
        String(item.id).includes(this.search);
      
      const matchCat = this.filterCat === 'All' || item.category === this.filterCat;
      
      return matchSearch && matchCat;
    });
  }

  get ingredients() { return this.inventory.ingredients(); }
  get recipeMappings() { return this.inventory.recipeMappings(); }
  
  get selectedItem() { return this.menu.items().find(m => m.id === this.currentMenuId); }
  get existingMapping() { return this.recipeMappings.find(r => r.menuItemId === this.currentMenuId); }
  get lines() { return this.editLines ?? this.existingMapping?.ingredients ?? []; }
  get displayLines() { return this.editing ? this.editLines ?? [] : this.lines; }

  get currentMenuId() { return this.selectedMenuId || this.menuItems[0]?.id || ''; }

  hasMapped(id: string) {
    return this.recipeMappings.some(r => r.menuItemId === String(id) && r.ingredients.length > 0);
  }
  ingredient(id: string) { return this.ingredients.find(i => i.id === id); }

  get costPerServing() {
    return this.lines.reduce((sum, l) => {
      const ing = this.ingredient(l.ingredientId);
      return ing ? sum + ing.unitCost * l.qtyPerServing : sum;
    }, 0);
  }

  get foodCostPct() {
    const price = this.selectedItem?.price || 0;
    if (price <= 0) return 0;
    return (this.costPerServing / price) * 100;
  }

   /** Lines with a known ingredient and a quantity above 0. */
  private get validLines() {
    return this.lines.filter(l => this.ingredient(l.ingredientId) && Number(l.qtyPerServing) > 0);
  }

  lineCost(l: RecipeIngredient) {
    const ing = this.ingredient(l.ingredientId);
    return ing ? ing.unitCost * (Number(l.qtyPerServing) || 0) : 0;
  }

  /** How many servings the current stock of this ingredient can make. */
  lineServings(l: RecipeIngredient): number | null {
    const ing = this.ingredient(l.ingredientId);
    const qty = Number(l.qtyPerServing);
    return ing && qty > 0 ? Math.floor(ing.currentStock / qty) : null;
  }

  /** Servings the current stock can make, and which ingredient limits it. */
  get servingsInfo(): { servings: number; limiting: string } | null {
    let best: { servings: number; limiting: string } | null = null;
    for (const l of this.validLines) {
      const s = this.lineServings(l);
      if (s === null) continue;
      if (best === null || s < best.servings) {
        best = { servings: s, limiting: this.ingredient(l.ingredientId)!.name };
      }
    }
    return best;
  }

  get grossProfit() {
    return (this.selectedItem?.price || 0) - this.costPerServing;
  }

  /** Price needed to hit the target food cost %, rounded up to the next ₱5. */
  get suggestedPrice() {
    const pct = Number(this.targetPct);
    if (!(pct > 0) || this.costPerServing <= 0) return 0;
    return Math.ceil(this.costPerServing / (pct / 100) / 5) * 5;
  }

  /** Ingredients not already used by another line of this recipe. */
  optionsFor(idx: number) {
    const usedElsewhere = new Set(
      (this.editLines ?? []).filter((_, i) => i !== idx).map(l => l.ingredientId),
    );
    return this.ingredients.filter(i => !usedElsewhere.has(i.id));
  }

  private clearErrors() {
    this.saveError = '';
    this.lineErrors = {};
  }

  private validateLines(): boolean {
    const lines = this.editLines ?? [];
    const errs: Record<number, string> = {};
    const seen = new Set<string>();
    lines.forEach((l, idx) => {
      if (!l.ingredientId) errs[idx] = 'Choose an ingredient.';
      else if (seen.has(l.ingredientId)) errs[idx] = 'This ingredient is already in the recipe.';
      else if (!(Number(l.qtyPerServing) > 0)) errs[idx] = 'Quantity must be greater than 0.';
      if (l.ingredientId) seen.add(l.ingredientId);
    });
    this.lineErrors = errs;
    this.saveError = '';
    if (Object.keys(errs).length > 0) {
      this.saveError = 'Please fix the highlighted lines before saving.';
      return false;
    }
    if (lines.length === 0) {
      this.saveError = 'Add at least one ingredient, or press Cancel to leave this item without a recipe.';
      return false;
    }
    return true;
  }

  selectItem(id: string) {
    this.selectedMenuId = id;
    this.editing = false;
    this.editLines = null;
    this.clearErrors();
  }

  startEdit() {
    this.editLines = (this.existingMapping?.ingredients ?? []).map(l => ({ ...l }));
    this.editing = true;
    this.clearErrors();
  }

    addLine() {
    const used = new Set((this.editLines ?? []).map(l => l.ingredientId));
    const next = this.ingredients.find(i => !used.has(i.id));
    this.editLines = [...(this.editLines ?? []), { ingredientId: next?.id ?? '', qtyPerServing: 0 }];
  }

  removeLine(idx: number) {
    this.editLines = (this.editLines ?? []).filter((_, i) => i !== idx);
  }

  handleSave() {
    const item = this.menu.items().find(m => m.id === this.currentMenuId);
    if (!item || this.editLines === null) return;
    if (!this.validateLines()) return;
    this.inventory.saveRecipeMapping({
      menuItemId: this.currentMenuId,
      menuItemName: item.name,
      ingredients: this.editLines
        .map(l => ({ ...l, qtyPerServing: +l.qtyPerServing }))
        .filter(l => l.ingredientId && l.qtyPerServing > 0),
    });
    this.editing = false;
    this.editLines = null;
  }

  cancel() {
    this.editing = false;
    this.editLines = null;
    this.clearErrors();
  }
}