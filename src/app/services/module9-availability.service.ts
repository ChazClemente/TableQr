import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { SupabaseService } from '../store/supabase.service';
import {
  Module9AvailabilityEvent, Module9Ingredient, Module9MenuItem, Module9MenuStatus,
} from '../core/models/module9.model';

export const LOW_SERVINGS = 5; // hanggang ilang servings ang tawag na "low stock"

/**
 * Pinagmulan ng datos: ang table na `ingredients` (parehong ginagamit ng Inventory page)
 * at ang `get_menu_max_servings()` (parehong ginagamit ng customer menu),
 * kaya iisa ang numero sa buong app.
 */
@Injectable({ providedIn: 'root' })
export class Module9AvailabilityService {
  private readonly db = inject(SupabaseService).client;
  private readonly destroyRef = inject(DestroyRef);
  private reloadTimer = 0;

  private readonly menuCatalog = signal<Module9MenuItem[]>([]);
  private readonly ingredientStock = signal<Module9Ingredient[]>([]);
  private readonly serverServings = signal<Map<number, number | null> | null>(null);
  private readonly availabilityEventState = signal<Module9AvailabilityEvent[]>([]);

  readonly ingredients = computed(() => this.ingredientStock());
  readonly availabilityEvents = computed(() => this.availabilityEventState());
  readonly menuStatuses = computed<Module9MenuStatus[]>(() =>
    this.menuCatalog().map((item) =>
      this.evaluateItem(item, this.ingredientStock(), this.serverServings()),
    ),
  );
  readonly summary = computed(() => {
    const statuses = this.menuStatuses();
    return {
      menuItems: statuses.length,
      available: statuses.filter((i) => i.isAvailable).length,
      unavailable: statuses.filter((i) => !i.isAvailable).length,
      lowStockIngredients: this.ingredientStock().filter((i) => i.currentStock <= i.lowStockThreshold).length,
    };
  });

  constructor() {
    const channel = this.db.channel('module9-live');
    for (const table of ['ingredients', 'availability_event', 'menu', 'ticket']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => this.scheduleReload());
    }
    channel.subscribe();
    this.destroyRef.onDestroy(() => {
      window.clearTimeout(this.reloadTimer);
      this.db.removeChannel(channel);
    });
    void this.load();
  }

  private scheduleReload(): void {
    window.clearTimeout(this.reloadTimer);
    this.reloadTimer = window.setTimeout(() => void this.load(), 300);
  }

  private async load(): Promise<void> {
    const [menu, recipes, ingredients, servings, events] = await Promise.all([
      this.db.from('menu').select('menu_id, menu_name, menu_category, price, image_url, stock_status').order('menu_id'),
      this.db.from('recipe_item').select('menu_id, ingredient_id, required_quantity'),
      this.db.from('ingredients').select('id, name, uom, current_stock, safety_stock'),
      this.db.rpc('get_menu_max_servings'),
      this.db.from('availability_event').select('*').order('event_time', { ascending: false }).limit(100),
    ]);
    const err = menu.error ?? recipes.error ?? ingredients.error ?? events.error;
    if (err) { console.error('Menu availability load failed', err); return; }

    // recipe_item.menu_id at ingredient_id ay text sa database, kaya String() ang key
    const recipeByMenu = new Map<string, { ingredientId: string; requiredQuantity: number }[]>();
    for (const r of (recipes.data ?? []) as any[]) {
      const key = String(r.menu_id);
      recipeByMenu.set(key, [
        ...(recipeByMenu.get(key) ?? []),
        { ingredientId: String(r.ingredient_id), requiredQuantity: Number(r.required_quantity) },
      ]);
    }
    const menuItems: Module9MenuItem[] = (menu.data ?? []).map((m: any) => ({
      id: m.menu_id,
      name: m.menu_name,
      category: String(m.menu_category).toUpperCase(),
      price: Number(m.price),
      imageUrl: m.image_url ?? undefined,
      stockStatus: m.stock_status ?? 'available',
      recipe: recipeByMenu.get(String(m.menu_id)) ?? [],
    }));

    const now = new Date();
    const stock: Module9Ingredient[] = (ingredients.data ?? []).map((i: any) => ({
      id: String(i.id),
      name: i.name,
      unit: i.uom ?? '',
      currentStock: Number(i.current_stock),
      lowStockThreshold: Number(i.safety_stock),
      updatedAt: now,
    }));

    if (servings.error) {
      console.error('get_menu_max_servings failed, computing locally', servings.error);
      this.serverServings.set(null);
    } else {
      this.serverServings.set(new Map(
        ((servings.data ?? []) as any[]).map((r) => [
          Number(r.menu_id), r.max_servings == null ? null : Number(r.max_servings),
        ]),
      ));
    }

    const menuName = new Map(menuItems.map((m) => [m.id, m.name]));
    this.menuCatalog.set(menuItems);
    this.ingredientStock.set(stock);
    this.availabilityEventState.set((events.data ?? []).map((e: any) => ({
      id: e.event_id,
      menuItemId: e.menu_id,
      menuItemName: menuName.get(e.menu_id) ?? 'Item #' + e.menu_id,
      ingredientId: null,
      ingredientName: '-',
      eventType: e.event_type,
      eventTime: new Date(e.event_time),
    })));
  }

  private evaluateItem(
    item: Module9MenuItem,
    ingredients: Module9Ingredient[],
    serverServings: Map<number, number | null> | null,
  ): Module9MenuStatus {
    const blockers = item.recipe.flatMap((part) => {
      const ing = ingredients.find((i) => i.id === part.ingredientId);
      if (!ing || ing.currentStock >= part.requiredQuantity) return [];
      return [{ ingredientId: ing.id, name: ing.name, stock: ing.currentStock, required: part.requiredQuantity }];
    });
    const manualOut = (item as unknown as { stockStatus?: string }).stockStatus === 'out_of_stock';

    // sangkap na pinakamabilis maubos (para sa "Limited by ...")
    let local: number | null = null;
    let limiting: Module9MenuStatus['limiting'];
    for (const part of item.recipe) {
      const ing = ingredients.find((i) => i.id === part.ingredientId);
      if (!ing || part.requiredQuantity <= 0) continue;
      const portions = Math.floor(ing.currentStock / part.requiredQuantity);
      if (local === null || portions < local) {
        local = portions;
        limiting = { name: ing.name, stock: ing.currentStock, unit: ing.unit };
      }
    }
    // ang bilang na ginagamit din ng customer menu (kasama ang naka-reserve na stock)
    const servings = serverServings?.has(item.id) ? serverServings.get(item.id)! : local;

    const isAvailable = blockers.length === 0 && !manualOut;
    const level = !isAvailable || servings === 0 ? 'out'
      : servings !== null && servings <= LOW_SERVINGS ? 'low' : 'ok';
    return { ...item, isAvailable, blockingIngredients: blockers, servings, level, limiting };
  }

  ingredientFor(id: string | null): Module9Ingredient | undefined {
    return this.ingredientStock().find((i) => i.id === id);
  }

  dependentDishNames(ingredientId: string): string[] {
    return this.menuCatalog()
      .filter((item) => item.recipe.some((p) => p.ingredientId === ingredientId))
      .map((item) => item.name);
  }

  formatTime(date: Date): string {
    return date.toLocaleTimeString('en-PH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
}
