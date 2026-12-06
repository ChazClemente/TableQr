import { Injectable, inject, signal } from '@angular/core';
import { SupabaseService } from './supabase.service';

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
  private db = inject(SupabaseService).client;

  notifications = signal<Notification[]>([]);

  constructor() {
    void this.load();

    this.db
      .channel('notifications-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notification' }, () =>
        void this.load(),
      )
      .subscribe();
  }

  private async load() {
    const { data, error } = await this.db
      .from('notification')
      .select('id, message, type, link, read, created_at')
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) { console.error('Notif load failed', error); return; }

    this.notifications.set(
      (data ?? []).map((n: any) => ({
        id: n.id,
        message: n.message,
        type: n.type,
        read: n.read,
        time: new Date(n.created_at),
        link: n.link ?? undefined,
      })),
    );
  }

  /**
   * Add a notification. Pass `opts.key` to make it happen only once across
   * ALL devices (use something event-specific like `requested-${bill.id}`).
   */
  async show(message: string, type: NotificationType = 'info', opts?: { link?: string; key?: string }) {
    const row = { message, type, link: opts?.link ?? null, dedupe_key: opts?.key ?? null };

    const { error } = opts?.key
      ? await this.db.from('notification').upsert(row, { onConflict: 'dedupe_key', ignoreDuplicates: true })
      : await this.db.from('notification').insert(row);

    if (error) console.error('Notif save failed', error);
    // no manual list update needed, the realtime channel triggers load()
  }

  async markAllAsRead() {
    this.notifications.update(prev => prev.map(n => ({ ...n, read: true })));
    const { error } = await this.db.from('notification').update({ read: true }).eq('read', false);
    if (error) console.error(error);
  }

  async clearAll() {
    this.notifications.set([]);
    const { error } = await this.db.from('notification').delete().gte('id', 0);
    if (error) console.error(error);
  }

  async markRead(id: number) {
  this.notifications.update(prev => prev.map(n => n.id === id ? { ...n, read: true } : n));
  const { error } = await this.db.from('notification').update({ read: true }).eq('id', id);
  if (error) console.error(error);
}

  unreadCount() {
    return this.notifications().filter(n => !n.read).length;
  }
}