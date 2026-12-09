import { Component, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import type { MenuItem } from '../../data/menu';
import { CartService } from '../../services/cart.service';
import { MenuService } from '../../services/menu.service';
import { Module8SubstitutionService } from '../../services/module8-substitution.service';
import { pickSubstitute } from '../../shared/substitute';

interface Notice {
  id: number;
  kind: 'out' | 'back';
  title: string;
  text: string;
  substitute: MenuItem | null;
}

/**
 * Customer-side live alerts. Lives in the customer layout so it works on every tab
 * (menu, cart, order, pay): tells the guest right away when a dish sells out or returns.
 */
@Component({
  selector: 'app-live-menu-notices',
  template: `
    @if (notices().length > 0) {
      <div class="fixed top-20 inset-x-3 z-50 flex flex-col gap-2 max-w-lg mx-auto pointer-events-none">
        @for (n of notices(); track n.id) {
          <div class="pointer-events-auto rounded-lg shadow-xl px-4 py-3"
               style="background: #FFF8EE; border: 1px solid #C4A882; animation: ln-in 0.25s ease-out"
               [style.border-left]="'4px solid ' + (n.kind === 'out' ? '#C0392B' : '#4A7C59')">
            <div class="flex items-start gap-2">
              <span class="text-lg leading-none">{{ n.kind === 'out' ? '⚠️' : '✅' }}</span>
              <div class="flex-1 min-w-0">
                <p class="text-sm font-bold" style="font-family: 'Playfair Display', serif; color: #2C1810">{{ n.title }}</p>
                <p class="text-xs mt-0.5" style="color: #6B4C35; font-family: 'Lato', sans-serif">{{ n.text }}</p>
                @if (n.substitute) {
                  <button (click)="addSubstitute(n)"
                    class="mt-2 text-xs px-3 py-1 rounded"
                    style="background: #7A3B1E; color: #FFF8EE; font-family: 'Lato', sans-serif; font-weight: 700">
                    + Add {{ n.substitute.name }}
                  </button>
                }
              </div>
              <button (click)="dismiss(n.id)" class="text-xs leading-none" style="color: #9B7B5A">✕</button>
            </div>
          </div>
        }
      </div>
    }
    <style>
      @keyframes ln-in { from { transform: translateY(-8px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
    </style>
  `,
})
export class LiveMenuNotices {
  private menu = inject(MenuService);
  private cart = inject(CartService);
  private substitution = inject(Module8SubstitutionService);

  notices = signal<Notice[]>([]);
  private previous: Map<string, boolean> | null = null;
  private counter = 0;

  constructor() {
    this.menu.watch();
    inject(DestroyRef).onDestroy(() => this.menu.unwatch());

    effect(() => {
      const items = this.menu.items();
      untracked(() => this.detect(items));
    });
  }

  private detect(items: MenuItem[]): void {
    if (!items.length) return;
    const current = new Map(items.map(i => [i.id, i.available]));

    // First load only records the starting state.
    if (!this.previous) {
      this.previous = current;
      return;
    }

    const inCart = new Set(this.cart.items().map(c => c.item.id));
    for (const item of items) {
      const before = this.previous.get(item.id);
      if (before === undefined || before === item.available) continue;

      if (before && !item.available) {
        const sub = pickSubstitute(item, items, this.substitution.rules(), this.menu.sales(), this.menu.maxServings());
        const cartNote = inCart.has(item.id) ? " It's in your cart, so please remove it before ordering." : '';
        this.push({
          kind: 'out',
          title: `${item.name} just sold out`,
          text: (sub ? `Try ${sub.name} instead.` : 'Sorry, it is no longer available.') + cartNote,
          substitute: sub,
        }, inCart.has(item.id) ? 15000 : 10000);
      } else if (!before && item.available) {
        this.push({
          kind: 'back',
          title: `${item.name} is available again`,
          text: 'Good news, you can order it now.',
          substitute: null,
        }, 6000);
      }
    }
    this.previous = current;
  }

  private push(n: Omit<Notice, 'id'>, ms: number): void {
    const id = this.counter++;
    this.notices.update(list => [{ ...n, id }, ...list].slice(0, 3));
    setTimeout(() => this.dismiss(id), ms);
  }

  dismiss(id: number): void {
    this.notices.update(list => list.filter(n => n.id !== id));
  }

  addSubstitute(n: Notice): void {
    if (n.substitute) this.cart.addToCart(n.substitute);
    this.dismiss(n.id);
  }
}
