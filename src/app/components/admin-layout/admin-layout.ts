import { Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { OrnateLeaf } from '../../components/ornate-leaf/ornate-leaf';
import { SupabaseService } from '../../store/supabase.service';
import { NotificationContainer } from '../notification-container/notification-container';
import { AdminLiveService } from '../../services/admin-live.service';

@Component({
  selector: 'app-admin-layout',
  imports: [RouterLink, RouterOutlet, OrnateLeaf, NotificationContainer],
  template: `
    <div class="min-h-screen flex flex-col" style="background-color: #F4ECD8">
      <header class="texture-paper border-b" style="background: linear-gradient(135deg, #2C1810 0%, #5C2E0A 100%); border-color: #C4A882; padding: 12px 20px">
        <div class="flex items-center gap-4">
          <app-ornate-leaf />
          <div>
            <h1 class="text-white text-base font-bold" style="font-family: 'Playfair Display', serif">
              Kainan Kay Aling Nene
            </h1>
            <p class="text-xs opacity-50" style="color: #E8D5B0; letter-spacing: 0.1em">
              {{ isKitchen() ? 'KITCHEN TERMINAL' : 'ADMIN TERMINAL' }}
            </p>
          </div>
          <div class="ml-auto flex items-center gap-4">
            @if (role() === 'admin') {
              <app-notification-container [toasts]="true" />
            }
            <button (click)="logout()"
              class="text-xs px-3 py-1 rounded border opacity-70 hover:opacity-100 transition-opacity"
              style="border-color: #C4A882; color: #E8D5B0; font-family: Lato">
              Log out
            </button>
          </div>
        </div>
      </header>

      <!-- Side nav for every role (admin = admin pages only, kitchen = kitchen pages only) -->
      <div class="flex flex-1 overflow-hidden">
        @if (role()) {
          <nav class="w-14 md:w-44 flex-shrink-0 border-r flex flex-col py-4 gap-1 overflow-y-auto" style="background: #FFF8EE; border-color: #C4A882">
            @for (item of nav(); track item.link; let i = $index) {
              @if (item.section && (i === 0 || item.section !== nav()[i - 1].section)) {
                <p class="hidden md:block px-4 pt-3 pb-1 text-[10px] font-bold uppercase" style="color: #B89B78; letter-spacing: 0.18em; font-family: Lato, sans-serif">{{ item.section }}</p>
              }
              <a [routerLink]="item.link"
                class="flex items-center justify-center md:justify-start gap-2 px-2 md:px-4 py-2.5 text-xs font-bold transition-all mx-1 md:mx-2 rounded"
                style="font-family: Lato, sans-serif"
                [attr.title]="item.label"
                [style.color]="isActive(item.link) ? '#7A3B1E' : '#9B7B5A'"
                [style.background]="isActive(item.link) ? '#7A3B1E15' : 'transparent'"
                [style.border-left]="isActive(item.link) ? '3px solid #7A3B1E' : '3px solid transparent'">
                <span class="text-base leading-none">{{ item.icon }}</span>
                <span class="hidden md:inline">{{ item.label }}</span>
              </a>
            }
          </nav>
        }
        <main class="flex-1 min-w-0"
  [class.p-6]="!isWide()"
  [class.max-w-5xl]="!isKitchen() && !isWide()"
  [class.mx-auto]="!isKitchen() && !isWide()"
  [class.md:p-10]="!isKitchen() && !isWide()">
          <ng-content />
          <router-outlet />
        </main>
      </div>
    </div>
  `,
    styles: [`.active-nav { background: #F4ECD8; font-weight: 700; border-bottom: 3px solid #7A3B1E; }`],
})
export class AdminLayout {
  router = inject(Router);
  private supabase = inject(SupabaseService);
  private live = inject(AdminLiveService);
    role = signal('');
  isKitchen = computed(() => this.role() === 'kitchen');
  nav = computed(() => (this.isKitchen() ? this.kitchenNav : ADMIN_NAV));
  isWide(): boolean {
  return this.router.url.split('?')[0].startsWith('/admin/menu'); // swap in your menu manager's actual path
}

  kitchenNav: NavItem[] = [
    { label: 'Kitchen Display',     link: '/admin/kds',          icon: '🍳' },
    { label: 'Menu List & Availability',       link: '/admin/stock',        icon: '📦' },
    { label: 'Workload',            link: '/admin/workload',     icon: '📊' },
    { label: 'Cooking Time Advisor',   link: '/admin/fire-time',    icon: '🔥' },
    { label: 'Substitution',        link: '/admin/substitution', icon: '🔄' },
  ];

  constructor() {
    this.supabase.getCurrentStaffProfile()
      .then(p => {
        const role = String(p?.role ?? '').toLowerCase();
        this.role.set(role);
        if (role === 'admin') void this.live.start();
      })
      .catch(() => {});
  }
  async logout() {
    this.live.stop();
    try {
      await this.supabase.signOut();
    } catch (e) {
      console.error('Sign out failed:', e);
    }
    await this.router.navigate(['/login']);
  }
    isActive(link: string): boolean {
    return this.router.url.split('?')[0].startsWith(link);
  }

  isHome(): boolean {
    return this.router.url.split('?')[0] === '/admin/home';
  }
}

export interface NavItem { label: string; link: string; icon: string; section?: string; }

export const ADMIN_NAV: NavItem[] = [
  { label: 'Dashboard',         link: '/admin/home',                icon: '🏠' },
  { label: 'Menu Manager',      link: '/admin/menu',                icon: '🍽', section: 'Front of House' },
  { label: 'Table QR Manager',  link: '/admin/qr',                  icon: '🔲', section: 'Front of House' },
  { label: 'User Management',   link: '/admin/users',               icon: '👥', section: 'System' },
  { label: 'Audit Log',         link: '/admin/audit',               icon: '📋', section: 'System' },
  { label: 'Analytics',         link: '/admin/analytics',           icon: '📈', section: 'System' },
  { label: 'Ingredient Master', link: '/inventory/ingredients',     icon: '🧂', section: 'Inventory' },
  { label: 'Recipe Mapping',    link: '/inventory/recipes',         icon: '📖', section: 'Inventory' },
  { label: 'Stock Monitor',     link: '/inventory/stock',           icon: '📊', section: 'Inventory' },
  { label: 'Purchase Orders',   link: '/inventory/purchase-orders', icon: '📦', section: 'Inventory' },
];

// Inventory pages are admin pages, so they share the same sidebar as the admin portal.
export const INVENTORY_NAV: NavItem[] = ADMIN_NAV;

@Component({
  selector: 'app-staff-layout',
  imports: [RouterLink, RouterLinkActive, OrnateLeaf, NotificationContainer],
  template: `
    <div class="min-h-screen" style="background-color: #F4ECD8">
      <header class="texture-paper border-b" style="background: linear-gradient(135deg, #2C1810 0%, #5C2E0A 100%); border-color: #C4A882; padding: 12px 20px">
        <div class="flex items-center gap-4">
          <app-ornate-leaf />
          <div>
            <h1 class="text-white text-base font-bold" style="font-family: 'Playfair Display', serif">
              Kainan Kay Aling Nene
            </h1>
            <p class="text-xs opacity-50" style="color: #E8D5B0; letter-spacing: 0.1em">ADMIN TERMINAL</p>
          </div>

          <div class="ml-auto flex items-center gap-4">
            <app-notification-container [toasts]="true" />
            <button (click)="logout()"
              class="text-xs px-3 py-1 rounded border opacity-70 hover:opacity-100 transition-opacity"
              style="border-color: #C4A882; color: #E8D5B0; font-family: Lato">
              Log out
            </button>
          </div>
        </div>
      </header>

      <div class="flex">
        <nav [class]="'shrink-0 border-r min-h-[calc(100vh-72px)] py-4 flex flex-col gap-1 ' + navClass()" style="background: #FFF8EE; border-color: #C4A882">
          @for (item of nav(); track item.link; let i = $index) {
            @if (item.section && (i === 0 || item.section !== nav()[i - 1].section)) {
              <p class="px-4 pt-3 pb-1 text-[10px] font-bold uppercase" style="color: #B89B78; letter-spacing: 0.18em; font-family: Lato, sans-serif">{{ item.section }}</p>
            }
            <a [routerLink]="item.link" routerLinkActive="active-nav"
              class="flex items-center gap-2 px-4 py-2.5 text-xs font-bold transition-all mx-2 rounded"
              style="color: #9B7B5A; font-family: Lato, sans-serif">
              <span class="text-base leading-none">{{ item.icon }}</span><span>{{ item.label }}</span>
            </a>
          }
        </nav>
        <main [class]="'flex-1 min-w-0 ' + mainClass()">
          <ng-content />
        </main>
      </div>
    </div>
  `,
  styles: [`.active-nav { background: #7A3B1E15; color: #7A3B1E !important; border-left: 3px solid #7A3B1E; }`],
  
})
export class StaffLayout {
  router = inject(Router);
  private supabase = inject(SupabaseService);
  private live = inject(AdminLiveService);
  constructor() {
    // Inventory pages are admin-only, so keep the realtime connection alive here too.
    void this.live.start();
  }
 subtitle = input('');
  nav = input<NavItem[]>([]);
  navClass = input('w-48');
  mainClass = input('p-6');

  async logout() {
    this.live.stop();
    try {
      await this.supabase.signOut();
    } catch (e) {
      console.error('Sign out failed:', e);
    }
    await this.router.navigate(['/login']);
  }
}