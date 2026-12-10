import { Component, computed, inject, signal, DestroyRef } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { CashierLayout } from '../../../components/cashier-layout/cashier-layout';
import { OrderTypeModal } from '../../../components/order-type-modal/order-type-modal';
import { type MenuItem, type Category } from '../../../data/menu'; 
import { MenuStore } from '../../../store/menu-store';
import { CashierStore, type BillItem, type OrderType } from '../../../store/cashier-store';
import { SupabaseService } from '../../../store/supabase.service'; 


interface CartLine {
  item: MenuItem;
  qty: number;
}

@Component({
  selector: 'app-pos-terminal',
  imports: [CashierLayout, OrderTypeModal],
  templateUrl: './pos-terminal.html',
})
export class PosTerminal {
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private store = inject(CashierStore);
  private menu = inject(MenuStore);
  private supabase = inject(SupabaseService).client; 

  categories = this.menu.categories;

  orderType = signal<OrderType | null>(null);
  tableLabel = signal('');
  activeCategory = signal<Category | null>(null);
  cart = signal<CartLine[]>([]);
  search = signal('');

  editingBillId = signal<string | null>(null);
  isLoadingExisting = signal(false);

  menuLoading = this.menu.loading;
  menuError = this.menu.error;
  saving = signal(false);
  saveError = signal<string | null>(null);

    private destroyRef = inject(DestroyRef);

  // quantities already in the order being edited (their stock was already used)
  private originalQty = new Map<string, number>();

  limitNotice = signal<string | null>(null);
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.route.queryParamMap.subscribe(params => {
          void this.menu.loadStock();
    const stockTimer = setInterval(() => void this.menu.loadStock(), 15000);
    this.destroyRef.onDestroy(() => clearInterval(stockTimer));
      const addToOrder = params.get('addToOrder');
      if (addToOrder) {
        this.isLoadingExisting.set(true);
        this.loadExistingOrder(addToOrder);
      }
    });
  }

  categoryTiles = computed(() => {
    const items = this.menu.items();
    const byCat = new Map<string, MenuItem[]>();
    
    for (const i of items) {
      if (!byCat.has(i.category)) byCat.set(i.category, []);
      byCat.get(i.category)!.push(i);
    }
    
    const known = this.categories().filter(c => byCat.has(c));
    const extra = [...byCat.keys()].filter(c => !this.categories().includes(c));
    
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
  });

  private async loadExistingOrder(billId: string) {
    if (this.menu.items().length === 0) {
      setTimeout(() => this.loadExistingOrder(billId), 300);
      return;
    }

    const { data, error } = await this.supabase
      .from('orders')
      .select(`
        order_id, order_type, table_id,
        order_item ( menu_id, quantity, item_subtotal, menu ( menu_name, menu_category ) )
      `)
      .eq('order_id', billId)
      .single();

    if (error || !data) {
      console.error("Could not fetch bill:", error);
      this.isLoadingExisting.set(false);
      return;
    }

    const table = this.store.tables().find(t => t.id === data.table_id);
    
    this.editingBillId.set(billId);
    this.orderType.set(data.order_type === 'dine-in' ? 'dine-in' : 'take-out');
    
    if (data.order_type === 'take-out') {
  this.tableLabel.set('Take-Out');
} else {
  this.tableLabel.set(table ? table.number : `Table ${data.table_id}`);
}
    
    const cartLines: CartLine[] = (data.order_item || []).map((i: any) => {
      const menuItem = this.menu.items().find(m => String(m.id) === String(i.menu_id));
      return {
        item: menuItem || {
          id: String(i.menu_id),
          name: i.menu?.menu_name || 'Unknown Item',
          category: i.menu?.menu_category as Category || 'Ulam',
          price: i.quantity > 0 ? Number(i.item_subtotal) / i.quantity : 0,
          available: true,
          image: 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=400&h=300&fit=crop'
        } as MenuItem,
        qty: i.quantity
      };
    });

    this.cart.set(cartLines);
        this.originalQty = new Map(
      cartLines.map(l => [l.item.id, l.qty] as [string, number]),
    );
    this.isLoadingExisting.set(false);
  }

  filteredItems = computed(() => {
    const active = this.activeCategory();
    const q = this.search().trim().toLowerCase();
    
    return this.menu.items().filter(m => {
      const matchCat = !active || m.category === active;
      const matchSearch = !q || m.name.toLowerCase().includes(q);
      return matchCat && matchSearch;
    });
  });

  subtotal = computed(() => this.cart().reduce((s, c) => s + c.item.price * c.qty, 0));
  serviceCharge = computed(() => Math.round(this.subtotal() * 0.05));
  total = computed(() => this.subtotal() + this.serviceCharge());

  handleOrderTypeSelect(e: { type: OrderType; label: string }) {
  this.orderType.set(e.type);
  this.tableLabel.set(e.type === 'take-out' ? 'Take-Out' : e.label);
}

  handleOrderTypeClose() {
    this.router.navigate(['/cashier/bills']);
  }

  changeOrderType() {
    this.orderType.set(null);
    this.cart.set([]);
    this.editingBillId.set(null);
        this.originalQty.clear();
  }

  selectCategory(cat: Category) {
    this.activeCategory.set(cat);
    this.search.set('');
  }

  goHome() {
    this.activeCategory.set(null);
    this.search.set('');
  }

  onSearch(e: Event) {
    this.search.set((e.target as HTMLInputElement).value);
  }

  qtyInCart(id: string) {
    return this.cart().find(c => c.item.id === id)?.qty;
  }

    /** Max servings of this item for the current order. null = no known limit. */
  maxFor(itemId: string): number | null {
    const max = this.menu.maxServings()[itemId];
    if (max == null) return null;
    return max + (this.originalQty.get(itemId) ?? 0);
  }

  atLimit(itemId: string, qty: number): boolean {
    const max = this.maxFor(itemId);
    return max !== null && qty >= max;
  }

  /** How many more can still be added. null = no known limit. */
  stockLeft(itemId: string): number | null {
    const max = this.maxFor(itemId);
    return max === null ? null : Math.max(max - (this.qtyInCart(itemId) ?? 0), 0);
  }

  private showLimit(name: string, max: number) {
    this.limitNotice.set(
      max <= 0
        ? `${name} is not available right now.`
        : `Only ${max} serving${max === 1 ? '' : 's'} of ${name} left.`,
    );
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => this.limitNotice.set(null), 3500);
  }

    addItem(item: MenuItem) {
    if (!item.available) return;

    const max = this.maxFor(item.id);
    const inCart = this.qtyInCart(item.id) ?? 0;
    if (max !== null && inCart + 1 > max) {
      this.showLimit(item.name, max);
      return;
    }

    this.cart.update(prev => {
      const ex = prev.find(c => c.item.id === item.id);
      return ex
        ? prev.map(c => (c.item.id === item.id ? { ...c, qty: c.qty + 1 } : c))
        : [...prev, { item, qty: 1 }];
    });
  }

  setQty(id: string, qty: number) {
    if (qty <= 0) {
      this.cart.update(prev => prev.filter(c => c.item.id !== id));
      return;
    }

    const max = this.maxFor(id);
    if (max !== null && qty > max) {
      const name = this.cart().find(c => c.item.id === id)?.item.name ?? 'This item';
      this.showLimit(name, max);
      if (max <= 0) {
        this.cart.update(prev => prev.filter(c => c.item.id !== id));
        return;
      }
      qty = max;
    }

    this.cart.update(prev => prev.map(c => (c.item.id === id ? { ...c, qty } : c)));
  }

  clearCart() {
    this.cart.set([]);
  }

  async handleConfirm() {
    const type = this.orderType();
    if (!this.cart().length || !type || this.saving()) return;
        const soldOut = this.cart().filter(c => {
      const live = this.menu.items().find(m => m.id === c.item.id);
      return live && !live.available;
    });
    if (soldOut.length) {
      this.saveError.set(`${soldOut.map(c => c.item.name).join(', ')} just went out of stock. Please remove it from the order.`);
      return;
    }
        const overStock = this.cart().filter(c => {
      const max = this.maxFor(c.item.id);
      return max !== null && c.qty > max;
    });
    if (overStock.length) {
      this.saveError.set(
        `Not enough stock for: ${overStock
          .map(c => `${c.item.name} (max ${this.maxFor(c.item.id)})`)
          .join(', ')}.`,
      );
      return;
    }

    const items: BillItem[] = this.cart().map(c => ({
      menuItemId: c.item.id,
      name: c.item.name,
      category: c.item.category,
      price: c.item.price,
      quantity: c.qty,
    }));

    this.saving.set(true);
    this.saveError.set(null);
    try {
      const existingId = this.editingBillId();

      if (existingId) {
        await this.store.updateBillItems(existingId, items, this.tableLabel());
              void this.menu.loadStock();
        this.router.navigate(['/cashier/bills'], { queryParams: { highlight: existingId } });
      } else {
        const bill = await this.store.createBill(items, type, this.tableLabel(), 'pos');
              void this.menu.loadStock();
        this.router.navigate(['/cashier/bills'], { queryParams: { highlight: bill.id } });
      }
    } catch (e) {
      console.error(e);
      this.saveError.set('Could not save the order. Please try again.');
    } finally {
      this.saving.set(false);
    }
  }
}