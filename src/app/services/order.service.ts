import { Injectable } from '@angular/core';
import { supabase } from './supabase';

export interface OrderLine {
  menuId: number;
  quantity: number;
  modifiers?: string;
}

export interface DbOrder {
  orderId: number;
  code: string; // shows the bill id, e.g. ORD-000098
  subtotal: number;
  total: number; // includes the service charge
  status: string;
}

export interface DbLatestItem {
  menuId: number;
  name: string;
  description: string | null;
  category: string;
  price: number;
  image: string | null;
  available: boolean;
  quantity: number;
}

export interface DbLatestOrder {
  orderId: number;
  code: string;
  status: string;
  total: number;
  items: DbLatestItem[];
}

@Injectable({ providedIn: 'root' })
export class OrderService {
  /** 'T01' -> 1 */
  static tableNumber(tableId: string): number {
    return Number(tableId.replace(/\D/g, ''));
  }

  static tokenKey(tableId: string): string {
    return `orderqr_token_${tableId}`; // same as sessionGuard
  }

  static code(orderId: number): string {
    return 'ORD-' + String(orderId).padStart(6, '0');
  }

  /** Same format, but built from the bill id so it matches the cashier side. */
  static billCode(billId: number): string {
    return 'ORD-' + String(billId).padStart(6, '0');
  }

  /** Looks up the bill id for an order. null if no bill row exists yet. */
  private async billIdOf(orderId: number): Promise<number | null> {
    const { data } = await supabase
      .from('bill')
      .select('bill_id')
      .eq('order_id', orderId)
      .order('bill_id', { ascending: false })
      .limit(1)
      .maybeSingle();
    return data?.bill_id ?? null;
  }

  async place(tableId: string, lines: OrderLine[]): Promise<DbOrder> {
    const token = sessionStorage.getItem(OrderService.tokenKey(tableId)) ?? '';

    const { data, error } = await supabase.rpc('place_order', {
      p_table_id: OrderService.tableNumber(tableId),
      p_token: token,
      p_items: lines,
    });

    if (error) throw new Error(error.message);

    const billId = await this.billIdOf(data.orderId);

    return {
      orderId: data.orderId,
      code: OrderService.billCode(billId ?? data.orderId),
      subtotal: Number(data.subtotal),
      total: Number(data.total),
      status: data.status,
    };
  }

  /** Latest order of the table in the current QR session. null if none yet. */
  async latest(tableId: string): Promise<DbLatestOrder | null> {
    const token = sessionStorage.getItem(OrderService.tokenKey(tableId)) ?? '';

    const { data, error } = await supabase.rpc('get_latest_order', {
      p_table_id: OrderService.tableNumber(tableId),
      p_token: token,
    });

    if (error) throw new Error(error.message);
    if (!data) return null;

    const billId = await this.billIdOf(data.orderId);

    return {
      orderId: data.orderId,
      code: OrderService.billCode(billId ?? data.orderId),
      status: data.status,
      total: Number(data.total),
      items: (data.items ?? []).map((i: any) => ({
        ...i,
        price: Number(i.price),
        quantity: Number(i.quantity),
      })),
    };
  }
}