import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { DatePipe } from '@angular/common';
import { Notification, NotificationStore } from '../../store/notification-store';

@Component({
  selector: 'app-notification-container',
  imports: [DatePipe],
  templateUrl: './notification-container.html',
  styleUrl: './notification-container.css'
})
export class NotificationContainer {
  store = inject(NotificationStore);
  private router = inject(Router);
  isOpen = signal(false);

  /** Show a floating popup for every new notification (used by the admin portal). */
  toasts = input(false);
  toastList = signal<Notification[]>([]);

  private seeded = false;
  private lastId = -1;

  constructor() {
    effect(() => {
      const latest = this.store.notifications()[0];
      untracked(() => {
        if (!this.seeded) {
          this.seeded = true;
          this.lastId = latest?.id ?? -1;
          return;
        }
        if (!latest || latest.id <= this.lastId) return;
        this.lastId = latest.id;
        if (!this.toasts()) return;
        this.toastList.update(list => [latest, ...list].slice(0, 3));
        setTimeout(() => this.dismissToast(latest.id), latest.type === 'critical' ? 9000 : 5500);
      });
    });
  }

  toggleDropdown() {
    this.isOpen.update(v => !v);
    if (this.isOpen()) {
      this.store.markAllAsRead();
    }
  }

  dismissToast(id: number) {
    this.toastList.update(list => list.filter(n => n.id !== id));
  }

  open(n: Notification) {
    if (!n.link) return;
    this.isOpen.set(false);
    this.dismissToast(n.id);
    void this.router.navigateByUrl(n.link);
  }

  icon(type: Notification['type']): string {
    return type === 'success' ? '✅' : type === 'warning' ? '⚠️' : type === 'critical' ? '🚨' : '🔔';
  }

  accent(type: Notification['type']): string {
    return type === 'success' ? '#4A7C59' : type === 'warning' ? '#D4A843' : type === 'critical' ? '#C0392B' : '#7A3B1E';
  }
}
