import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router } from '@angular/router';
import { NotificationStore, type Notification } from '../../store/notification-store';

@Component({
  selector: 'app-notification-panel',
  imports: [DatePipe],
  template: `
    <div class="relative">
      <!-- Bell, sits beside Log out -->
      <button
  (click)="open.set(!open())"
  class="relative w-9 h-9 flex items-center justify-center rounded-full bg-white border shadow opacity-90 hover:opacity-100 transition-opacity"
  style="border-color: #C4A882">
  🔔
  @if (notif.unreadCount() > 0) {
    <span class="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] rounded-full px-1.5">
      {{ notif.unreadCount() }}
    </span>
  }
</button>

      @if (open()) {
        <!-- click outside to close -->
        <div class="fixed inset-0 z-40" (click)="open.set(false)"></div>

        <div class="absolute right-0 top-full mt-2 z-50 w-80 max-h-[28rem] flex flex-col bg-white rounded-lg shadow-lg border">
          <div class="flex items-center justify-between p-3 border-b text-sm">
            <span class="font-semibold">Notifications</span>
            <div class="flex gap-3">
              <button (click)="notif.markAllAsRead()" class="text-gray-500">Read all</button>
            </div>
          </div>

          <div class="flex items-center gap-2 p-3 border-b">
            <input type="date" [value]="date() ?? ''"
                   (change)="date.set($any($event.target).value || null)"
                   class="border rounded px-2 py-1 text-sm flex-1" />
            @if (date()) {
              <button (click)="date.set(null)" class="text-xs text-gray-500">All dates</button>
            }
          </div>

          <div class="overflow-y-auto">
            @for (n of filtered(); track n.id) {
              <button (click)="go(n)"
                      class="w-full text-left p-3 border-b text-sm hover:bg-gray-50"
                      [class.bg-blue-50]="!n.read">
                <p>{{ n.message }}</p>
                <p class="text-xs text-gray-400">{{ n.time | date: 'MMM d, h:mm a' }}</p>
              </button>
            } @empty {
              <p class="p-4 text-sm text-gray-400 text-center">Nothing here</p>
            }
          </div>
        </div>
      }
    </div>
  `,
})
export class NotificationPanel {
  notif = inject(NotificationStore);
  private router = inject(Router);

  open = signal(false);
  date = signal<string | null>(null);

  filtered = computed(() => {
    const d = this.date();
    const list = this.notif.notifications();
    return d ? list.filter(n => n.time.toLocaleDateString('en-CA') === d) : list;
  });

  go(n: Notification) {
    void this.notif.markRead(n.id);
    if (n.link) {
      this.open.set(false);
      void this.router.navigateByUrl(n.link);
    }
  }
}