import { Routes } from '@angular/router';
import { sessionGuard } from './guards/session.guard';
import { roleGuard } from './guards/role.guard';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'login' },
  { path: 'login', loadComponent: () => import('./pages/login/login').then(m => m.Login) },
  { path: 'set-password', loadComponent: () => import('./pages/set-password/set-password').then(m => m.SetPassword) },

  // INVALID / EXPIRED QR Session
  {
    path: 'invalid-session',
    loadComponent: () => import('./guards/invalid.session').then(m => m.InvalidSession),
  },
  // ADMIN (admin pages) + KITCHEN (kitchen pages) share this layout shell
  {
    path: 'admin',
    canActivate: [roleGuard(['admin', 'kitchen'])],
    loadComponent: () => import('./components/admin-layout/admin-layout').then(m => m.AdminLayout),
    children: [
      { path: '', redirectTo: 'qr', pathMatch: 'full' },

      // Admin lang
      { path: 'home',      canActivate: [roleGuard(['admin'])], loadComponent: () => import('./pages/admin/admin-home/admin-home').then(m => m.AdminHome) },
      { path: 'qr',        canActivate: [roleGuard(['admin'])], loadComponent: () => import('./pages/admin-qr/admin-qr').then(m => m.AdminQr) },
      { path: 'menu',      canActivate: [roleGuard(['admin'])], loadComponent: () => import('./pages/admin/menu-manager/menu-manager').then(m => m.MenuManager) },
      { path: 'users',     canActivate: [roleGuard(['admin'])], loadComponent: () => import('./pages/admin/user-management/user-management').then(m => m.UserManagement) },
      { path: 'audit',     canActivate: [roleGuard(['admin'])], loadComponent: () => import('./pages/admin/audit-log/audit-log').then(m => m.AuditLog) },
      { path: 'analytics', canActivate: [roleGuard(['admin'])], loadComponent: () => import('./pages/admin/analytics/analytics').then(m => m.Analytics) },

      // Kitchen only
      { path: 'kds',          canActivate: [roleGuard(['kitchen'])], loadComponent: () => import('./pages/admin/kds/kds').then(m => m.Kds) },
      { path: 'stock',        canActivate: [roleGuard(['kitchen'])], loadComponent: () => import('./pages/admin/stock-control/stock-control').then(m => m.StockControl) },
      { path: 'fire-time',    canActivate: [roleGuard(['kitchen'])], loadComponent: () => import('./pages/admin/fire-time-advisor/fire-time-advisor').then(m => m.FireTimeAdvisor) },
      { path: 'substitution', canActivate: [roleGuard(['kitchen'])], loadComponent: () => import('./pages/admin/substitution-suggestion/substitution-suggestion').then(m => m.SubstitutionSuggestion) },
    ],
  },

  // CASHIER only
  { path: 'cashier/pos',      canActivate: [roleGuard(['cashier'])], loadComponent: () => import('./pages/cashier/pos-terminal/pos-terminal').then(m => m.PosTerminal) },
  { path: 'cashier/bills',    canActivate: [roleGuard(['cashier'])], loadComponent: () => import('./pages/cashier/bill-settlement/bill-settlement').then(m => m.BillSettlement) },
  { path: 'cashier/receipts', canActivate: [roleGuard(['cashier'])], loadComponent: () => import('./pages/cashier/receipts/receipts').then(m => m.Receipts) },
  { path: 'cashier/closing',  canActivate: [roleGuard(['cashier'])], loadComponent: () => import('./pages/cashier/day-closing/day-closing').then(m => m.DayClosingComponent) },
   
    // WAITER (view only)
  { path: 'waiter', canActivate: [roleGuard(['waiter'])], loadComponent: () => import('././pages/waiter/waiter-view/waiter-view').then(m => m.WaiterView) },
  // Inventory
  { path: 'inventory/ingredients', canActivate: [roleGuard(['admin'])], loadComponent: () => import('./pages/inventory/ingredient-master/ingredient-master').then(m => m.IngredientMaster) },
  { path: 'inventory/recipes', canActivate: [roleGuard(['admin'])], loadComponent: () => import('./pages/inventory/recipe-mapping/recipe-mapping').then(m => m.RecipeMapping) },
  { path: 'inventory/stock', canActivate: [roleGuard(['admin'])], loadComponent: () => import('./pages/inventory/stock-monitor/stock-monitor').then(m => m.StockMonitor) },
  { path: 'inventory/purchase-orders', canActivate: [roleGuard(['admin'])], loadComponent: () => import('./pages/inventory/purchase-orders/purchase-orders').then(m => m.PurchaseOrders) },

  // Customer
 // Customer (naka-nest sa CustomerLayout)
{
  path: 'table/:tableId',
  canActivate: [sessionGuard],
  loadComponent: () => import('./components/customer-layout/customer-layout').then(m => m.CustomerLayout),
  children: [
    { path: '', redirectTo: 'menu', pathMatch: 'full' },
    { path: 'menu', loadComponent: () => import('./pages/menu/menu').then(m => m.Menu) },
    { path: 'cart', loadComponent: () => import('./pages/cart/cart').then(m => m.Cart) },
    { path: 'status', loadComponent: () => import('./pages/order-status/order-status').then(m => m.OrderStatus) },
    { path: 'order', redirectTo: 'status', pathMatch: 'full' },
    { path: 'payment', loadComponent: () => import('./pages/payment/payment').then(m => m.Payment) },
  ],
},

  { path: '**', redirectTo: '' },
];