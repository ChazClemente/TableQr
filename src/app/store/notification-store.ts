import { Injectable, signal } from '@angular/core';

export type NotificationType = 'success' | 'info' | 'warning' | 'critical';

export interface Notification {
  id: number;
  message: string;
  type: NotificationType;
  read: boolean;
  time: Date;
  /** Optional route to open when the notification is clicked. */
  link?: string;
}

@Injectable({ providedIn: 'root' })
export class NotificationStore {
  notifications = signal<Notification[]>([]);
  private counter = 0;
  private recentKeys = new Map<string, number>();

  /**
   * Add a notification. Pass `opts.key` to ignore repeats of the same event
   * for 10 seconds (useful for realtime events that can fire more than once).
   */
  show(message: string, type: NotificationType = 'info', opts?: { link?: string; key?: string }) {
    if (opts?.key) {
      const last = this.recentKeys.get(opts.key);
      if (last && Date.now() - last < 10_000) return;
      this.recentKeys.set(opts.key, Date.now());
    }
    const id = this.counter++;
    const newNotif: Notification = { id, message, type, read: false, time: new Date(), link: opts?.link };
    this.notifications.update(prev => [newNotif, ...prev].slice(0, 50));
  }

  markAllAsRead() {
    this.notifications.update(prev => prev.map(n => ({ ...n, read: true })));
  }

  clearAll() {
    this.notifications.set([]);
  }

  unreadCount() {
    return this.notifications().filter(n => !n.read).length;
  }
}
