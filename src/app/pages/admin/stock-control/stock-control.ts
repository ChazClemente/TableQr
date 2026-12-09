import { Component, computed, inject, signal } from '@angular/core';
import { LOW_SERVINGS, Module9AvailabilityService } from '../../../services/module9-availability.service';

@Component({
  selector: 'app-stock-control',
  imports: [],
  templateUrl: './stock-control.html',
  styleUrl: './stock-control.css',
})
export class StockControl {
  readonly availability = inject(Module9AvailabilityService);
  readonly categoryFilter = signal<string>('All');
  readonly searchQuery = signal('');
  readonly levelFilter = signal<'all' | 'ok' | 'low' | 'out'>('all');
  readonly sortMode = signal<'low' | 'high' | 'name'>('low');
  readonly lowServings = LOW_SERVINGS;
  readonly barMax = 20; // servings na tinuturing na "puno" ang bar
    readonly failedImages = signal<Set<number | string>>(new Set());

  imageFor(dish: { id: number | string; name: string }): string {
    const d = dish as unknown as { imageUrl?: string; image_url?: string };
    const slug = dish.name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return d.imageUrl || d.image_url || `images/${slug}.jpg`;
  }

  imageFailed(id: number | string): void {
    this.failedImages.update((s) => new Set(s).add(id));
  }
  readonly ingredients = this.availability.ingredients;
  readonly summary = this.availability.summary;
  readonly availabilityEvents = this.availability.availabilityEvents;
  readonly menuStatuses = this.availability.menuStatuses;

  readonly categoryOptions = computed(() => ['All', ...new Set(this.menuStatuses().map((i) => i.category))]);
  readonly visibleDishes = computed(() => {
    const category = this.categoryFilter();
    const query = this.searchQuery().trim().toLocaleLowerCase();
    const level = this.levelFilter();
    const sort = this.sortMode();
    const rank = (s: number | null) => (s === null ? Infinity : s);
    return this.menuStatuses()
      .filter((item) =>
        (category === 'All' || item.category === category)
        && (level === 'all' || item.level === level)
        && (!query || item.name.toLocaleLowerCase().includes(query)))
      .sort((a, b) =>
        sort === 'name' ? a.name.localeCompare(b.name)
        : sort === 'high' ? rank(b.servings) - rank(a.servings) || a.name.localeCompare(b.name)
        : rank(a.servings) - rank(b.servings) || a.name.localeCompare(b.name));
  });

  readonly counts = computed(() => {
    const all = this.menuStatuses();
    return {
      all: all.length,
      ok: all.filter((d) => d.level === 'ok').length,
      low: all.filter((d) => d.level === 'low').length,
      out: all.filter((d) => d.level === 'out').length,
    };
  });

  readonly lowIngredients = computed(() =>
    this.ingredients()
      .filter((i) => i.currentStock <= i.lowStockThreshold)
      .sort((a, b) => a.currentStock / (a.lowStockThreshold || 1) - b.currentStock / (b.lowStockThreshold || 1))
      .slice(0, 8),
  );

  setLevel(level: 'all' | 'ok' | 'low' | 'out'): void { this.levelFilter.set(level); }
  setSort(event: Event): void { this.sortMode.set((event.target as HTMLSelectElement).value as 'low' | 'high' | 'name'); }
  barWidth(servings: number | null): number {
    return servings === null ? 0 : Math.min(100, Math.round((servings / this.barMax) * 100));
  }
  levelLabel(level: string): string {
    return level === 'out' ? 'OUT OF STOCK' : level === 'low' ? 'LOW STOCK' : 'AVAILABLE';
  }

  setCategory(category: string): void {
    this.categoryFilter.set(category);
  }

  setSearch(event: Event): void {
    this.searchQuery.set((event.target as HTMLInputElement).value);
  }

  categoryIcon(category: string): string {
    const icons: Record<string, string> = {
      All: '\u{1F37D}', PAMPAGANA: '\u{1F957}', SABAW: '\u{1F372}', ULAM: '\u{1F356}',
      'KANIN & PANSIT': '\u{1F35A}', MERIENDA: '\u{1F96E}', INUMIN: '\u{1F964}',
    };
    return icons[category] ?? '\u{1F37D}';
  }

  formatTime(date: Date): string {
    return this.availability.formatTime(date);
  }
}