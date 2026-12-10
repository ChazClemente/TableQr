import { Injectable, inject, signal, computed } from '@angular/core';
import type { MenuItem, Category } from '../data/menu';
import { SupabaseService } from './supabase.service';
import type { RealtimeChannel } from '@supabase/supabase-js';
export interface ModifierOption { label: string; addPrice: number; }
export interface Modifier { id: string; name: string; options: ModifierOption[]; required: boolean; }

export interface ManagedMenuItem extends MenuItem {
  modifiers: Modifier[];
  tags: string[];
}
@Injectable({ providedIn: 'root' })
export class MenuStore {
  private sb = inject(SupabaseService).client;

  readonly items = signal<MenuItem[]>([]);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
    /** Max servings still available per menu item (key = menu id). Missing/null = no known limit. */
  readonly maxServings = signal<Record<string, number | null>>({});
  // Store the category emojis here
  readonly categoryEmojis = signal<Record<string, string>>({});
  private channel: RealtimeChannel | null = null;
  private syncTimer = 0;

  // Dynamically extract categories from the loaded items
  readonly categories = computed(() => {
    const allCats = this.items().map(i => i.category);
    return [...new Set(allCats)].sort() as Category[];
  });

  constructor() {
    this.load();
    this.watch();
  }

  async load() {
    if (this.items().length === 0) this.loading.set(true);
    
    // 1. Fetch the menu items
    const { data: menuData, error: menuError } = await this.sb
      .from('menu') 
      .select('*')
      .order('menu_name');

    if (menuError) {
      this.error.set(menuError.message);
      console.error("Menu Error:", menuError);
      this.loading.set(false);
      void this.loadStock();
      return;
    }

    // 2. Try to fetch the emojis from menu_items (if the table exists)
    try {
      const { data: emojiData } = await this.sb.from('menu_items').select('category, emoji');
      if (emojiData) {
        const emojiMap: Record<string, string> = {};
        emojiData.forEach((row: any) => {
          if (row.category && row.emoji) {
            emojiMap[row.category] = row.emoji;
          }
        });
        
        this.categoryEmojis.set(emojiMap);
      }
    } catch (e) {
      console.warn("Could not load emojis from menu_items", e);
    }

    // 3. Map the menu items
    const mappedItems: MenuItem[] = (menuData ?? []).map((m: any) => ({
      id: String(m.menu_id),
      name: m.menu_name,
      description: m.description || '', 
      price: Number(m.price),
      category: m.menu_category as Category,
      available: m.stock_status !== 'out_of_stock',
      image: m.image_url || 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=400&h=300&fit=crop', 
      popular: m.popular || false, 
    }));

    this.items.set(mappedItems);
    this.loading.set(false);
  }
    async saveMenuItem(item: ManagedMenuItem, isNew: boolean) {
    const row = {
      menu_name: item.name,
      description: item.description,
      price: item.price,
      menu_category: item.category,
      image_url: item.image || null,
      popular: item.popular ?? false,
      stock_status: item.available ? 'available' : 'out_of_stock',
    };

    const { data, error } = isNew
      ? await this.sb.from('menu').insert(row).select('menu_id').single()
      : await this.sb.from('menu').update(row).eq('menu_id', item.id).select('menu_id').single();

    if (error) { console.error('Save menu error:', error); throw error; }
    await this.load();
    return String(data.menu_id);
  }

    async loadStock(): Promise<void> {
    const { data, error } = await this.sb.rpc('get_menu_max_servings');
    if (error || !data) return; // keep the last known limits
    const next: Record<string, number | null> = {};
    for (const r of data as any[]) {
      next[String(r.menu_id)] = r.max_servings == null ? null : Number(r.max_servings);
    }
    this.maxServings.set(next);
  }

  async deleteMenuItem(id: string) {
    const { error } = await this.sb.from('menu').delete().eq('menu_id', id);
    if (error) { console.error('Delete menu error:', error); throw error; }
    await this.load();
  }

  async toggleAvailable(id: string) {
    const item = this.items().find(i => i.id === id);
    if (!item) return;
    const { error } = await this.sb
      .from('menu')
      .update({ stock_status: item.available ? 'out_of_stock' : 'available' })
      .eq('menu_id', id);
    if (error) { console.error('Toggle error:', error); throw error; }
    await this.load();
  }
  async setAvailable(id: string, available: boolean) {
    const { error } = await this.sb
      .from('menu')
      .update({ stock_status: available ? 'available' : 'out_of_stock' })
      .eq('menu_id', id);
    if (error) throw error;
    this.items.update(list => list.map(item => item.id === id ? { ...item, available } : item));
  }
    /** Realtime: stock changes show up on the POS instantly, no refresh. */
  watch(): void {
    if (this.channel) return;
    this.channel = this.sb
      .channel('cashier-menu-live')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'menu' }, (p: any) => {
        this.patch(p.new);
        this.queueSync();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'menu' }, () => this.queueSync())
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'menu' }, () => this.queueSync())
      .subscribe();
  }

  unwatch(): void {
    window.clearTimeout(this.syncTimer);
    if (this.channel) {
      void this.sb.removeChannel(this.channel);
      this.channel = null;
    }
  }

  /** Apply the changed row right away, no waiting for a reload. */
  private patch(r: any): void {
    if (!r?.menu_id) return;
    const id = String(r.menu_id);
    this.items.update(list =>
      list.map(i =>
        i.id !== id
          ? i
          : {
              ...i,
              name: r.menu_name ?? i.name,
              description: r.description ?? i.description,
              price: r.price != null ? Number(r.price) : i.price,
              category: (r.menu_category ?? i.category) as Category,
              available: r.stock_status != null ? r.stock_status !== 'out_of_stock' : i.available,
              image: r.image_url ?? i.image,
              popular: r.popular != null ? !!r.popular : i.popular,
            },
      ),
    );
  }

  /** Quiet full reload shortly after a change, as a safety net. */
  private queueSync(): void {
    window.clearTimeout(this.syncTimer);
    this.syncTimer = window.setTimeout(() => void this.load(), 1500);
  }


}