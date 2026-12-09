import { Injectable, signal } from '@angular/core';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabase';
import type { Category, MenuItem } from '../data/menu';

@Injectable({ providedIn: 'root' })
export class MenuService {
  readonly items = signal<MenuItem[]>([]);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
    /** Max servings the kitchen can still make per menu item (key = menu id). Missing/null = no known limit. */
  readonly maxServings = signal<Record<string, number | null>>({});

  /** Bilang ng naorder kada ulam nitong nakaraang 30 araw (key = menu id). Para sa ranking ng substitute. */
  readonly sales = signal<Record<string, number>>({});

  private channel: RealtimeChannel | null = null;
  private syncTimer = 0;

  async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);

    const { data, error } = await supabase
      .from('menu')
      .select('menu_id, menu_name, menu_category, price, stock_status, description, image_url, popular')
      .order('menu_id', { ascending: true });

    if (error) {
      this.error.set(error.message);
      this.loading.set(false);
      return;
    }

    this.items.set(
      (data ?? []).map((r: any): MenuItem => ({
        id: String(r.menu_id),
        name: r.menu_name,
        description: r.description ?? '',
        price: Number(r.price),
        category: r.menu_category as Category,
        available: r.stock_status === 'available',
        image: r.image_url ?? '',
        popular: !!r.popular,
      })),
    );
    this.loading.set(false);
    void this.loadStock();
    void this.loadSales();
  }

  async loadSales(): Promise<void> {
    const { data, error } = await supabase.rpc('get_menu_sales');
    if (error || !data) return; // walang sales data: popular flag at presyo na lang ang gagamitin
    const next: Record<string, number> = {};
    for (const r of data as any[]) next[String(r.menu_id)] = Number(r.qty_sold);
    this.sales.set(next);
  }
    async loadStock(): Promise<void> {
    const { data, error } = await supabase.rpc('get_menu_max_servings');
    if (error || !data) return; // keep last known limits
    const next: Record<string, number | null> = {};
    for (const r of data as any[]) {
      next[String(r.menu_id)] = r.max_servings == null ? null : Number(r.max_servings);
    }
    this.maxServings.set(next);
  }
  /** Realtime: dishes going out of stock / coming back show up on every customer screen instantly. */
  watch(): void {
    if (this.channel) return;
    this.channel = supabase
      .channel('customer-menu-live')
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
      void supabase.removeChannel(this.channel);
      this.channel = null;
    }
  }

  /** Apply the changed row immediately, no waiting for a reload. */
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
              available: r.stock_status != null ? r.stock_status === 'available' : i.available,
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
