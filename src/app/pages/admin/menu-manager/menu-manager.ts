import { ChangeDetectorRef, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { Category } from '../../../data/menu';
import { MenuStore, type ManagedMenuItem } from '../../../store/menu-store';
import { InventoryStore } from '../../../store/inventory-store';
import { addAuditEvent } from '../../../store/user-store';
import { SupabaseService } from '../../../store/supabase.service';


const CAT_COLORS = ['#7A3B1E', '#4A7C59', '#8B6914', '#5C2E0A', '#C0392B', '#2C6080'];

const BLANK: ManagedMenuItem = {
  id: '', name: '', description: '', price: 0, category: 'Ulam',
  available: true, popular: false, image: '', modifiers: [], tags: [],
};

@Component({
  selector: 'app-menu-manager',
  imports: [FormsModule],
  templateUrl: './menu-manager.html',
})
export class MenuManager {
  private menu = inject(MenuStore);
  private inventory = inject(InventoryStore);
  private router = inject(Router);
  private cdr = inject(ChangeDetectorRef);
  // inside export class MenuManager { ... }

private supabase = inject(SupabaseService);
uploading = false;
uploadError = '';

private async shrink(file: File, maxW = 1200): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxW / bmp.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return new Promise((res, rej) =>
    canvas.toBlob(b => (b ? res(b) : rej(new Error('resize failed'))), 'image/jpeg', 0.85));
}

async onImagePicked(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  if (!file.type.startsWith('image/')) {
    this.uploadError = 'Please pick an image file.';
    return;
  }

  this.uploading = true;
  this.uploadError = '';
  try {
    const blob = await this.shrink(file);
    const path = `${this.form.id || 'item'}-${Date.now()}.jpg`;
    const bucket = this.supabase.client.storage.from('menu-images'); // use your real property name

    const { error } = await bucket.upload(path, blob, { contentType: 'image/jpeg' });
    if (error) throw error;

    this.form.image = bucket.getPublicUrl(path).data.publicUrl;
    this.imageUrlError = '';
  } catch (e: any) {
    console.error('upload error', e);
    this.uploadError = 'Upload failed: ' + (e?.message ?? 'unknown error');
  }
  this.uploading = false;
  input.value = '';
  this.cdr.markForCheck();
}

  get recipeMappings() { return this.inventory.recipeMappings(); }
  get ingredients() { return this.inventory.ingredients(); }

  recipeFor(menuItemId: string) {
    return this.recipeMappings.find(recipe => recipe.menuItemId === menuItemId);
  }

  manageRecipe(menuItemId: string) {
    this.router.navigate(['/inventory/recipes'], { queryParams: { menuItemId } });
  }

  recipeStockStatus(menuItemId: string): 'unmapped' | 'good' | 'low' | 'critical' {
    const recipe = this.recipeFor(menuItemId);
    if (!recipe || recipe.ingredients.length === 0) return 'unmapped';
    const mappedIngredients = recipe.ingredients
      .map(line => this.ingredients.find(ingredient => ingredient.id === line.ingredientId))
      .filter((ingredient): ingredient is NonNullable<typeof ingredient> => !!ingredient);
    if (mappedIngredients.length !== recipe.ingredients.length) return 'unmapped';
    const statuses = mappedIngredients.map(ingredient => this.inventory.stockStatus(ingredient));
    if (statuses.includes('Critical')) return 'critical';
    if (statuses.includes('Low')) return 'low';
    return 'good';
  }

  servingsLeft(menuItemId: string): number | null {
    const recipe = this.recipeFor(menuItemId);
    if (!recipe || recipe.ingredients.length === 0) return null;
    let min = Infinity;
    for (const line of recipe.ingredients) {
      const ingredient = this.ingredients.find(i => i.id === line.ingredientId);
      if (!ingredient || !(line.qtyPerServing > 0)) return null;
      min = Math.min(min, Math.floor(ingredient.currentStock / line.qtyPerServing));
    }
    return Number.isFinite(min) ? min : null;
  }

  get categories() { return this.menu.categories(); }

  // NEW: Get images for categories
  categoryTiles = () => {
    const items = this.items;
    const byCat = new Map<string, ManagedMenuItem[]>();
    
    for (const i of items) {
      if (!byCat.has(i.category)) byCat.set(i.category, []);
      byCat.get(i.category)!.push(i);
    }
    
    const known = this.categories.filter(c => byCat.has(c));
    const extra = [...byCat.keys()].filter(c => !this.categories.includes(c as Category));
    
    return [...known, ...extra].map(name => {
      const list = byCat.get(name)!;
      const best = list.find(i => i.popular && i.available) ?? list.find(i => i.popular);
      const pick = (best && best.image ? best : undefined) ??
                   list.find(i => i.available && i.image) ??
                   list.find(i => i.image);
      
      return {
        name: name as Category,
        image: pick?.image ?? ''
      };
    });
  };

  catColor(c: string) {
    const i = this.categories.indexOf(c as Category);
    return CAT_COLORS[(i < 0 ? 0 : i) % CAT_COLORS.length];
  }

  filterCat: Category | 'All' = 'All';
  search = '';
  form: ManagedMenuItem = structuredClone(BLANK);
  showForm = false;
  isNew = false;
  setupNewRecipe = false;
  confirmDelete: string | null = null;
  imageUrlError = '';
  nameError = '';
  recipeDraft: { ingredientId: string; qtyPerServing: number }[] = [];
  priceError = '';
  quickFilter: 'all' | 'unavailable' | 'norecipe' | 'low' = 'all';
  notice: string | null = null;
  availWarning: { id: string; message: string } | null = null;
  deleteBlocked: string | null = null;

  get setupChecklist() {
    return this.items
      .filter(item => !this.recipeFor(item.id)?.ingredients.length)
      .map(item => ({
        id: item.id,
        name: item.name,
        recipeComplete: false,
        available: item.available,
      }));
  }

  get incompleteSetupCount() {
    return this.setupChecklist.filter(item => !item.recipeComplete).length;
  }

  async toggleAvailable(id: string) {
    const item = this.items.find(menuItem => menuItem.id === id);
    if (!item) return;
    if (!item.available) {
      const status = this.recipeStockStatus(id);
      const servings = this.servingsLeft(id);
      let message = '';
      if (status === 'unmapped') message = 'This item has no recipe mapped, so stock cannot be tracked.';
      else if (servings === 0) message = 'There is not enough ingredient stock to make even 1 serving.';
      else if (status === 'critical') message = 'A recipe ingredient is at critical stock.';
      if (message) {
        this.availWarning = { id, message };
        return;
      }
    }
    await this.applyAvailability(id, !item.available);
  }

  async confirmAvailability() {
    const warning = this.availWarning;
    this.availWarning = null;
    if (warning) await this.applyAvailability(warning.id, true);
  }

  private async applyAvailability(id: string, available: boolean) {
    try {
      await this.menu.setAvailable(id, available);
    } catch {
      this.notice = 'Could not update menu availability.';
    }
    this.cdr.markForCheck();
  }

  get outOfStockAvailable() {
    return this.items.filter(i => i.available && this.servingsLeft(i.id) === 0);
  }

  async markOutOfStockUnavailable() {
    for (const item of this.outOfStockAvailable) {
      await this.applyAvailability(item.id, false);
    }
  }

  get unavailableCount() { return this.items.filter(i => !i.available).length; }
  get noRecipeCount() { return this.items.filter(i => this.recipeStockStatus(i.id) === 'unmapped').length; }
  get lowStockCount() {
    return this.items.filter(i => {
      const status = this.recipeStockStatus(i.id);
      return status === 'low' || status === 'critical';
    }).length;
  }

  get items(): ManagedMenuItem[] {
    return this.menu.items().map(i => ({ ...i, modifiers: [], tags: [] }));
  }

  get visible() {
    return this.items.filter(i => {
      const matchCat = this.filterCat === 'All' || i.category === this.filterCat;
      const matchSearch = !this.search || i.name.toLowerCase().includes(this.search.toLowerCase());
      const status = this.recipeStockStatus(i.id);
      const matchQuick =
        this.quickFilter === 'all' ||
        (this.quickFilter === 'unavailable' && !i.available) ||
        (this.quickFilter === 'norecipe' && status === 'unmapped') ||
        (this.quickFilter === 'low' && (status === 'low' || status === 'critical'));
      return matchCat && matchSearch && matchQuick;
    });
  }

  count(c: Category) { return this.items.filter(i => i.category === c).length; }

  openNew() {
    this.form = { ...structuredClone(BLANK), id: `m${this.items.length + 1}` };
    this.isNew = true;
    this.imageUrlError = '';
    this.nameError = '';
    this.priceError = '';
    this.setupNewRecipe = false;
    this.recipeDraft = [];
    this.showForm = true;
  }

  openEdit(item: ManagedMenuItem) {
    this.form = structuredClone(item);
    this.imageUrlError = '';
    this.nameError = '';
    this.priceError = '';
    this.isNew = false;
    this.showForm = true;
  }

  async handleSave() {
    const form = this.form;
    if (this.isNew && !form.image.trim()) {
      this.imageUrlError = 'Please enter an image URL for the new menu item.';
      return;
    }
    this.imageUrlError = '';
    this.nameError = '';
    this.priceError = '';
    const normalizedName = form.name.trim().toLocaleLowerCase();
    const duplicate = this.items.find(item =>
      item.id !== form.id && item.name.trim().toLocaleLowerCase() === normalizedName,
    );
    if (duplicate) {
      this.nameError = `A menu item named “${duplicate.name}” already exists.`;
      return;
    }
    if (!form.name.trim()) {
      this.nameError = 'Please enter an item name.';
      return;
    }
    if (!(Number(form.price) > 0)) {
      this.priceError = 'Price must be greater than 0.';
      return;
    }
    const wasExisting = this.items.find(i => i.id === form.id);
    if (wasExisting && wasExisting.price !== form.price) {
      addAuditEvent({ action: 'price_change', userId: 'U01', userName: 'Nene Reyes', detail: `${form.name}: ₱${wasExisting.price} → ₱${form.price}`, severity: 'warn' });
    } else {
      addAuditEvent({ action: 'menu_add', userId: 'U01', userName: 'Nene Reyes', detail: `${this.isNew ? 'Added' : 'Updated'}: ${form.name}`, severity: 'info' });
    }
    try {
      const savedMenuId = await this.menu.saveMenuItem(form, this.isNew);
      if (this.isNew && this.setupNewRecipe) {
        this.inventory.saveRecipeMapping({
          menuItemId: savedMenuId,
          menuItemName: form.name,
          ingredients: this.recipeDraft
            .map(line => ({ ...line, qtyPerServing: Number(line.qtyPerServing) }))
            .filter(line => line.ingredientId && line.qtyPerServing > 0),
        });
      }
      this.showForm = false;
      this.cdr.markForCheck();
    } catch {
      this.notice = 'Could not save the menu item.';
    }
  }

  async handleDelete(id: string) {
    const item = this.items.find(i => i.id === id);
    if (item) addAuditEvent({ action: 'menu_delete', userId: 'U01', userName: 'Nene Reyes', detail: `Deleted: ${item.name}`, severity: 'warn' });
    try {
      await this.menu.deleteMenuItem(id);
    } catch (e: any) {
      if (e?.code === '23503') this.deleteBlocked = id;
      else this.notice = 'Could not delete the menu item.';
    }
    this.confirmDelete = null;
    this.cdr.markForCheck();
  }

  async markUnavailableInstead() {
    const id = this.deleteBlocked;
    this.deleteBlocked = null;
    if (id) await this.applyAvailability(id, false);
  }

  closeOnBackdrop(e: MouseEvent) {
    if (e.target === e.currentTarget) this.showForm = false;
  }

  addRecipeIngredient() {
    this.recipeDraft.push({ ingredientId: this.ingredients[0]?.id ?? '', qtyPerServing: 0 });
  }

  removeRecipeIngredient(index: number) {
    this.recipeDraft.splice(index, 1);
  }

  addModifier() {
    this.form.modifiers.push({ id: `md${Date.now()}`, name: '', options: [{ label: '', addPrice: 0 }], required: false });
  }
  removeModifier(idx: number) { this.form.modifiers.splice(idx, 1); }
  addOption(modIdx: number) { this.form.modifiers[modIdx].options.push({ label: '', addPrice: 0 }); }
  removeOption(modIdx: number, optIdx: number) { this.form.modifiers[modIdx].options.splice(optIdx, 1); }
}