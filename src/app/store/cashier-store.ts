
import { Injectable, computed, inject, signal } from '@angular/core';
import { SupabaseService } from './supabase.service';

export type OrderType = 'dine-in' | 'take-out';
export type BillStatus = 'open' | 'settled' | 'voided';
export type DiscountType = 'none' | 'senior' | 'pwd';
export type PaymentMethod = 'cash' | 'gcash' | 'maya' | 'qr payment';

export interface DiningTable {
  id: number;
  number: string;
}

export interface BillItem {
  menuItemId: string;
  name: string;
  category: string;
  price: number;
  quantity: number;
  orderItemId?: number;
  refundedQty?: number;
  served?: boolean;
}

export interface DiscountRecord {
  type: DiscountType;
  label: string;
  idNumber?: string;
  customerName?: string;
  cardData?: string;
  percent: number;
  appliedAt: Date;
  appliedBy: string;
}

export interface Transaction {
  id: string;
  billId: string;
  orderType: OrderType;
  tableLabel?: string;
  items: BillItem[];
  subtotal: number;
  serviceCharge: number;
  discount?: DiscountRecord;
  discountAmount: number;
  total: number;
  amountTendered: number;
  change: number;
  paymentMethod: PaymentMethod;
  settledAt: Date;
  cashier: string;
  billStatus?: string;
  refundedAmount?: number;
}

export interface CashMovement {
  id: number;
  businessDate: string;
  type: 'in' | 'out';
  amount: number;
  reason: string;
  cashier: string;
  at: Date;
}

export interface PeriodReport {
  type: 'daily' | 'monthly';
  key: string;
  label: string;
  totalTransactions: number;
  grossSales: number;
  totalDiscounts: number;
  totalRefunds: number;
  netSales: number;
  cashSales: number;
  ewalletSales: number;
  serviceCharges: number;
  days: {
    date: string;
    transactions: number;
    netSales: number;
  }[];
  txns: Transaction[];
}

export interface Bill {
  id: string;
  orderType: OrderType;
  tableLabel?: string;
  source: 'pos' | 'qr' | 'cash-request';
  items: BillItem[];
  subtotal: number;
  serviceCharge: number;
  discount?: DiscountRecord;
  discountAmount: number;
  total: number;
  status: BillStatus;
  createdAt: Date;
  note?: string;
}

export interface CashDrawer {
  balance: number;
  openingBalance: number;
  transactions: {
    amount: number;
    type: 'in' | 'out';
    note: string;
    at: Date;
  }[];
}

export interface DiscountCatalogEntry {
  type: DiscountType;
  label: string;
  percent: number;
  needsId: boolean;
}

export interface DiscountAuditEntry {
  id: number;
  billId: string;
  action: 'applied' | 'removed';
  type: string;
  label: string;
  percent: number;
  amount: number;
  customerName?: string;
  idNumber?: string;
  cardData?: string;
  appliedBy: string;
  at: Date;
  tableLabel?: string;
}

export interface DayClosing {
  businessDate: string;
  totalTransactions: number;
  grossSales: number;
  totalDiscounts: number;
  totalRefunds: number;
  serviceCharges: number;
  netSales: number;
  cashSales: number;
  ewalletSales: number;
  openingBalance: number;
  expectedCash: number;
  actualCash: number;
  discrepancy: number;
  openBills: number;
  closedBy: string;
  closedAt: Date;
  cashIn: number;
  cashOut: number;
  notes: string;
  denominations?: Record<string, number>;
}

const MANILA_TIME_ZONE = 'Asia/Manila';

const MANILA_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: MANILA_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export const manilaDate = (date: Date): string => {
  const parts = MANILA_DATE_FORMAT.formatToParts(date);

  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;

  return `${year}-${month}-${day}`;
};

export const manilaToday = (): string => manilaDate(new Date());

const addDays = (date: string, days: number): string => {
  const value = new Date(`${date}T00:00:00Z`);

  value.setUTCDate(value.getUTCDate() + days);

  return value.toISOString().slice(0, 10);
};

const nextMonthStart = (month: string): string => {
  const [year, monthNumber] = month.split('-').map(Number);

  return monthNumber === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(monthNumber + 1).padStart(2, '0')}-01`;
};

/**
 * Summarizes sales and payments.
 *
 * Refunds reduce net sales, but do not automatically reduce
 * the cash collected figure used for drawer reconciliation.
 */
function summarize(txns: Transaction[]) {
  const sum = (
    list: Transaction[],
    getAmount: (txn: Transaction) => number,
  ) => list.reduce((total, txn) => total + getAmount(txn), 0);

  const totalCash = sum(
    txns.filter((txn) => txn.paymentMethod === 'cash'),
    (txn) => txn.total,
  );

  const totalEwallet = sum(
    txns.filter((txn) => txn.paymentMethod !== 'cash'),
    (txn) => txn.total,
  );

  const totalDiscounts = sum(
    txns,
    (txn) => txn.discountAmount,
  );

  const totalRefunds = sum(
    txns,
    (txn) => txn.refundedAmount ?? 0,
  );

  const totalSales = totalCash + totalEwallet - totalRefunds;

  const grossSales = totalCash + totalEwallet + totalDiscounts;

  const serviceCharges = sum(
    txns,
    (txn) => txn.serviceCharge,
  );

  return {
    totalSales,
    grossSales,
    totalCash,
    totalEwallet,
    totalDiscounts,
    totalRefunds,
    serviceCharges,
  };
}

function summarizeCashMovements(movements: CashMovement[]) {
  const cashIn = movements
    .filter((movement) => movement.type === 'in')
    .reduce((total, movement) => total + movement.amount, 0);

  const cashOut = movements
    .filter((movement) => movement.type === 'out')
    .reduce((total, movement) => total + movement.amount, 0);

  return {
    cashIn,
    cashOut,
  };
}

const PAYMENT_SELECT = `
  *,
  bill (
    order_id,
    discount_amount,
    bill_status,
    refunded_amount,
    refund (
      refund_item (
        order_item_id,
        quantity
      )
    ),
    orders (
      order_type,
      subtotal,
      created_at,
            order_item (
        order_item_id,
        menu_id,
        quantity,
        item_subtotal,
        ticket_item (
          item_status,
          quantity
        ),
        menu (
          menu_name,
          menu_category
        )
      )
    )
  )
`;

@Injectable({ providedIn: 'root' })
export class CashierStore {
  private readonly supabase = inject(SupabaseService);
private readonly sb = this.supabase.client;

  readonly bills = signal<Bill[]>([]);
  readonly transactions = signal<Transaction[]>([]);
  readonly cashMovements = signal<CashMovement[]>([]);
  readonly tables = signal<DiningTable[]>([]);

  readonly cashDrawer = signal<CashDrawer>({
    balance: 5000,
    openingBalance: 5000,
    transactions: [],
  });

  readonly discountCatalog = signal<DiscountCatalogEntry[]>([]);
  readonly discountAudit = signal<DiscountAuditEntry[]>([]);
  readonly closings = signal<DayClosing[]>([]);

  readonly todayClosing = computed(() =>
    this.closings().find(
      (closing) => closing.businessDate === manilaToday(),
    ) ?? null,
  );

  readonly dailySummary = computed(() => {
    const today = manilaToday();

    const todayTxns = this.transactions().filter(
      (txn) => manilaDate(txn.settledAt) === today,
    );

    const sales = summarize(todayTxns);

    const movements = this.cashMovements().filter(
      (movement) => movement.businessDate === today,
    );

    const { cashIn, cashOut } = summarizeCashMovements(movements);

    return {
      todayTxns,
      ...sales,
      cashIn,
      cashOut,
      expectedDrawer:
        this.cashDrawer().openingBalance +
        sales.totalCash +
        cashIn -
        cashOut,
    };
  });

  constructor() {
    void this.loadOpenBills();
    void this.loadTransactions();
    void this.loadTables();
    void this.loadDiscountCatalog();
    void this.loadDiscountAudit();
    void this.loadClosings();
    void this.loadCashMovements();
  }

    // Name of whoever is signed in right now (from profiles.display_name)
  private async currentStaffName(fallback = 'Cashier'): Promise<string> {
    try {
      const profile = await this.supabase.getCurrentStaffProfile();
      return profile?.name?.trim() || fallback;
    } catch {
      return fallback;
    }
  }
  // --------------------------------------------------
  // TABLES
  // --------------------------------------------------

  async loadTables(): Promise<void> {
    const { data, error } = await this.sb
      .from('tables')
      .select('*')
      .eq('table_status', 'active');

    if (error) {
      console.error('Error loading tables:', error);
      return;
    }

    this.tables.set(
      (data ?? [])
        .map((row: any) => ({
          id: row.table_id,
          number: row.table_number,
        }))
        .sort((a, b) =>
          String(a.number).localeCompare(
            String(b.number),
            undefined,
            { numeric: true },
          ),
        ),
    );
  }

  // --------------------------------------------------
  // OPEN BILLS
  // --------------------------------------------------

  async loadOpenBills(): Promise<void> {
    const { data, error } = await this.sb
      .from('orders')
      .select(`
        order_id,
        order_type,
        order_status,
        order_source,
        subtotal,
        table_id,
        created_at,
        bill!inner (
          bill_status,
          bill_requested,
          total_amount,
          discount_amount
        ),
        order_item (
          menu_id,
          quantity,
          item_subtotal,
          menu (
            menu_name,
            menu_category
          )
        )
      `)
      .eq('order_status', 'pending')
      .in('bill.bill_status', ['open', 'unpaid']);

    if (error) {
      console.error('Error loading orders:', error);
      return;
    }

    const visible = (data ?? []).filter((row: any) => {
      const bill = Array.isArray(row.bill)
        ? row.bill[0]
        : row.bill;

      return (
        row.order_source === 'pos' ||
        bill?.bill_requested === true
      );
    });

    this.bills.set(
      visible.map((row: any): Bill => {
        const bill = Array.isArray(row.bill)
          ? row.bill[0]
          : row.bill;

        const isTakeOut = row.order_type !== 'dine-in';

        const table = this.tables().find(
          (entry) => entry.id === row.table_id,
        );

        const subtotal = Number(row.subtotal ?? 0);
        const discountAmount = Number(
          bill?.discount_amount ?? 0,
        );

        const taxBase = subtotal - discountAmount;
        const serviceCharge = Math.round(taxBase * 0.05);

        return {
          id: row.order_id,
          orderType: isTakeOut ? 'take-out' : 'dine-in',

          tableLabel: isTakeOut
            ? undefined
            : table
              ? table.number
              : row.table_id
                ? `Table ${row.table_id}`
                : undefined,

          source: 'pos',

          items: (row.order_item ?? []).map((item: any) => ({
            menuItemId: String(item.menu_id),
            name: item.menu?.menu_name || 'Unknown Item',
            category: item.menu?.menu_category || 'Ulam',
            price:
              item.quantity > 0
                ? Number(item.item_subtotal) / item.quantity
                : 0,
            quantity: item.quantity,
          })),

          subtotal,
          serviceCharge,
          discountAmount,

          discount: discountAmount > 0
            ? {
                type: 'senior',
                label: 'Discount',
                percent: 20,
                appliedAt: new Date(),
                appliedBy: 'Cashier',
              }
            : undefined,

          total: Number(
            bill?.total_amount ?? taxBase + serviceCharge,
          ),

          status:
            row.order_status === 'completed' ||
            bill?.bill_status === 'paid'
              ? 'settled'
              : 'open',

          createdAt: row.created_at
            ? new Date(row.created_at)
            : new Date(),
        };
      }),
    );
  }

  // --------------------------------------------------
  // PAYMENT MAPPING
  // --------------------------------------------------

  private readonly mapPayment = (row: any): Transaction => {
    const bill = Array.isArray(row.bill)
      ? row.bill[0]
      : row.bill;

    const order = Array.isArray(bill?.orders)
      ? bill.orders[0]
      : bill?.orders;

    const refundedByItem = new Map<number, number>();

    const refunds = Array.isArray(bill?.refund)
      ? bill.refund
      : bill?.refund
        ? [bill.refund]
        : [];

    for (const refund of refunds) {
      for (const item of refund.refund_item ?? []) {
        const previous =
          refundedByItem.get(item.order_item_id) ?? 0;

        refundedByItem.set(
          item.order_item_id,
          previous + Number(item.quantity),
        );
      }
    }

        const items: BillItem[] = (
      order?.order_item ?? []
    ).map((item: any) => {
      const ticketItems = Array.isArray(item.ticket_item)
        ? item.ticket_item
        : item.ticket_item
          ? [item.ticket_item]
          : [];

      // ignore cancelled lines (quantity 0), same as the KDS does
      const active = ticketItems.filter(
        (t: any) => Number(t.quantity ?? 1) > 0,
      );

      return {
        menuItemId: String(item.menu_id),
        name: item.menu?.menu_name || 'Unknown Item',
        category: item.menu?.menu_category || 'Ulam',

        price:
          item.quantity > 0
            ? Number(item.item_subtotal) / item.quantity
            : 0,

        quantity: item.quantity,
        orderItemId: item.order_item_id,

        // served = the kitchen marked it "Served" on the KDS
        served:
          active.length > 0 &&
          active.every(
            (t: any) =>
              String(t.item_status).toLowerCase() === 'served',
          ),

        refundedQty:
          refundedByItem.get(item.order_item_id) ?? 0,
      };
    });
    const subtotal = Number(order?.subtotal ?? 0);
    const discountAmount = Number(
      bill?.discount_amount ?? 0,
    );

    const taxBase = subtotal - discountAmount;
    const serviceCharge = Math.round(taxBase * 0.05);
    const total = taxBase + serviceCharge;

    const settledAt = new Date(
      row.paid_at ?? order?.created_at ?? Date.now(),
    );

    // Normalize payment method values from the database.
    const method = String(
      row.payment_method ?? '',
    ).toLowerCase().trim();

    let paymentMethod: PaymentMethod = 'qr payment';

    if (method === 'cash') {
      paymentMethod = 'cash';
    } else if (method === 'gcash') {
      paymentMethod = 'gcash';
    } else if (method === 'maya') {
      paymentMethod = 'maya';
    }

    return {
      id: String(row.payment_id),

      billId:
        row.bill_id != null
          ? String(row.bill_id)
          : 'N/A',

      orderType:
        order?.order_type === 'take-out'
          ? 'take-out'
          : 'dine-in',

      tableLabel: undefined,
      items,

      subtotal,
      serviceCharge,
      discountAmount,

      discount: discountAmount > 0
        ? {
            type: 'senior',
            label: 'Discount',
            percent: 20,
            appliedAt: new Date(),
            appliedBy: 'Cashier',
          }
        : undefined,

      total,
      amountTendered: total,
      change: 0,

      paymentMethod,
      settledAt,
            cashier: row.cashier_name || 'Cashier',

      billStatus: bill?.bill_status,

      refundedAmount: Number(
        bill?.refunded_amount ?? 0,
      ),
    };
  };

  // --------------------------------------------------
  // TRANSACTIONS
  // --------------------------------------------------

  async loadTransactions(): Promise<void> {
    const pageSize = 500;
    const transactions: Transaction[] = [];

    try {
      for (
        let offset = 0;
        ;
        offset += pageSize
      ) {
        const { data, error } = await this.sb
          .from('payment')
          .select(PAYMENT_SELECT)
          .in('payment_status', ['completed', 'verified'])
          .order('paid_at', { ascending: false })
          .order('payment_id', { ascending: false })
          .range(offset, offset + pageSize - 1);

        if (error) throw error;

        const page = data ?? [];

        transactions.push(
          ...page.map(this.mapPayment),
        );

        if (page.length < pageSize) {
          break;
        }
      }

      this.transactions.set(transactions);
    } catch (error) {
      console.error('Error loading payments:', error);
    }
  }

  // --------------------------------------------------
  // DISCOUNT CATALOG
  // --------------------------------------------------

  async loadDiscountCatalog(): Promise<void> {
    const { data, error } = await this.sb
      .from('discount_types')
      .select('*')
      .eq('active', true);

    if (error) {
      console.error('Error loading discount types:', error);
      return;
    }

    this.discountCatalog.set(
      (data ?? []).map((row: any) => ({
        type: row.type,
        label: row.label,
        percent: Number(row.percent),
        needsId: row.needs_id,
      })),
    );
  }

  // --------------------------------------------------
  // DISCOUNT AUDIT
  // --------------------------------------------------

  async loadDiscountAudit(): Promise<void> {
    const { data, error } = await this.sb
      .from('discount_audit')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      console.error('Error loading discount audit:', error);
      return;
    }

    this.discountAudit.set(
      (data ?? []).map((row: any) => ({
        id: row.id,
        billId: row.bill_id,
        action: row.action,
        type: row.discount_type,
        label: row.label,
        percent: Number(row.percent),
        amount: Number(row.amount),
        customerName: row.customer_name,
        idNumber: row.id_number,
        cardData: row.card_data,
        appliedBy: row.applied_by,
        at: new Date(row.created_at),
      })),
    );
  }

  // --------------------------------------------------
  // DAY CLOSINGS
  // --------------------------------------------------

  private readonly mapClosing = (row: any): DayClosing => ({
    businessDate: row.business_date,

    totalTransactions: Number(
      row.total_transactions ?? 0,
    ),

    grossSales: Number(row.gross_sales ?? 0),
    totalDiscounts: Number(row.total_discounts ?? 0),
    totalRefunds: Number(row.total_refunds ?? 0),
    serviceCharges: Number(row.service_charges ?? 0),
    netSales: Number(row.net_sales ?? 0),

    cashSales: Number(row.cash_sales ?? 0),
    ewalletSales: Number(row.ewallet_sales ?? 0),

    openingBalance: Number(row.opening_balance ?? 0),
    expectedCash: Number(row.expected_cash ?? 0),
    actualCash: Number(row.actual_cash ?? 0),
    discrepancy: Number(row.discrepancy ?? 0),

    openBills: Number(row.open_bills ?? 0),

    closedBy: row.closed_by ?? 'Cashier',

    closedAt: row.created_at
      ? new Date(row.created_at)
      : new Date(),

    cashIn: Number(row.cash_in ?? 0),
    cashOut: Number(row.cash_out ?? 0),

    notes: row.notes ?? '',

    denominations: row.denominations ?? undefined,
  });

  async loadClosings(): Promise<void> {
    const { data, error } = await this.sb
      .from('day_closings')
      .select('*')
      .order('business_date', { ascending: false })
      .limit(30);

    if (error) {
      console.error('Error loading closings:', error);
      return;
    }

    this.closings.set(
      (data ?? []).map(this.mapClosing),
    );
  }

  // --------------------------------------------------
  // CASH MOVEMENTS
  // --------------------------------------------------

  private async fetchCashMovements(
    businessDate: string,
  ): Promise<CashMovement[]> {
    const pageSize = 500;
    const movements: CashMovement[] = [];

    for (
      let offset = 0;
      ;
      offset += pageSize
    ) {
      const { data, error } = await this.sb
        .from('cash_movement')
        .select('*')
        .eq('business_date', businessDate)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + pageSize - 1);

      if (error) throw error;

      const page = data ?? [];

      movements.push(
        ...page.map((row: any): CashMovement => ({
          id: Number(row.id),
          businessDate: row.business_date,
          type: row.type,
          amount: Number(row.amount),
          reason: row.reason,
          cashier: row.cashier,
          at: new Date(row.created_at),
        })),
      );

      if (page.length < pageSize) {
        return movements;
      }
    }
  }

  async loadCashMovements(): Promise<void> {
    try {
      this.cashMovements.set(
        await this.fetchCashMovements(manilaToday()),
      );
    } catch (error) {
      console.error('Error loading cash movements:', error);
    }
  }

    async addCashMovement(
    type: 'in' | 'out',
    amount: number,
    reason: string,
    cashier?: string,
  ): Promise<void> {
    const date = manilaToday();
    const cleanReason = reason.trim();

    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('Enter an amount above 0.');
    }

    if (!cleanReason) {
      throw new Error('Please enter a reason.');
    }

    if (this.closings().some(
      (closing) => closing.businessDate === date,
    )) {
      throw new Error('Today is already closed.');
    }

    // Check the database too, in case the local list is outdated.
    const { data: closing, error: closingError } = await this.sb
      .from('day_closings')
      .select('business_date')
      .eq('business_date', date)
      .maybeSingle();

    if (closingError) throw closingError;

    if (closing) {
      await this.loadClosings();
      throw new Error('Today is already closed.');
    }

    const { error } = await this.sb
      .from('cash_movement')
      .insert({
        business_date: date,
        type,
        amount,
        reason: cleanReason,
                cashier: cashier ?? (await this.currentStaffName()),
      });

    if (error) throw error;

    await this.loadCashMovements();
  }

  // --------------------------------------------------
  // CREATE BILL
  // --------------------------------------------------

  async createBill(
    items: BillItem[],
    orderType: OrderType,
    tableLabel?: string,
    source: Bill['source'] = 'pos',
  ): Promise<Bill> {
    const subtotal = items.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0,
    );

    const serviceCharge = Math.round(subtotal * 0.05);
    const total = subtotal + serviceCharge;

    const { data: order, error: orderError } = await this.sb
      .from('orders')
      .insert({
        order_type: orderType,
        order_status: 'pending',
        order_source: 'pos',
        subtotal,

        table_id:
          orderType === 'take-out'
            ? 1
            : tableLabel
              ? Number(tableLabel.replace(/\D/g, ''))
              : 1,
      })
      .select()
      .single();

    if (orderError) throw orderError;

    const { error: itemsError } = await this.sb
      .from('order_item')
      .insert(
        items.map((item) => ({
          order_id: order.order_id,
          menu_id: item.menuItemId,
          quantity: item.quantity,
          item_subtotal: item.price * item.quantity,
        })),
      );

    if (itemsError) throw itemsError;

    const { error: billError } = await this.sb
      .from('bill')
      .insert({
        order_id: order.order_id,
        bill_status: 'open',
        total_amount: total,
        discount_amount: 0,
      });

    if (billError) throw billError;

    const bill: Bill = {
      id: order.order_id,
      orderType,
      tableLabel:
        orderType === 'take-out'
          ? undefined
          : tableLabel,
      source,
      items,
      subtotal,
      serviceCharge,
      discountAmount: 0,
      total,
      status: 'open',
      createdAt: new Date(),
    };

    this.bills.update(
      (previous) => [bill, ...previous],
    );

    return bill;
  }

  // --------------------------------------------------
  // UPDATE BILL ITEMS
  // --------------------------------------------------

  async updateBillItems(
    billId: string,
    items: BillItem[],
    tableLabel?: string,
  ): Promise<void> {
    const subtotal = items.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0,
    );

    const serviceCharge = Math.round(subtotal * 0.05);
    const total = subtotal + serviceCharge;

    await this.sb
      .from('order_item')
      .delete()
      .eq('order_id', billId);

    const { error: itemsError } = await this.sb
      .from('order_item')
      .insert(
        items.map((item) => ({
          order_id: billId,
          menu_id: item.menuItemId,
          quantity: item.quantity,
          item_subtotal: item.price * item.quantity,
        })),
      );

    if (itemsError) throw itemsError;

    await this.sb
      .from('orders')
      .update({ subtotal })
      .eq('order_id', billId);

    await this.sb
      .from('bill')
      .update({ total_amount: total })
      .eq('order_id', billId);

    await this.loadOpenBills();
  }

  // --------------------------------------------------
  // SETTLE BILL
  // --------------------------------------------------

  async settleBill(
    billId: string,
    amountTendered: number,
    paymentMethod: PaymentMethod,
  ): Promise<Transaction | null> {
    const bill = this.bills().find(
      (entry) =>
        entry.id === billId &&
        (
          entry.status === 'open' ||
          (entry.status as string) === 'unpaid'
        ),
    );

    if (!bill) return null;

    const { data: billData, error: findError } = await this.sb
      .from('bill')
      .select('bill_id')
      .eq('order_id', billId)
      .single();

    if (findError || !billData) {
      throw new Error('Bill not found.');
    }

    const actualBillId = billData.bill_id;
    const now = new Date().toISOString();

    await this.sb
      .from('orders')
      .update({ order_status: 'completed' })
      .eq('order_id', billId);

    await this.sb
      .from('bill')
      .update({ bill_status: 'paid' })
      .eq('bill_id', actualBillId);

    const { data: pending } = await this.sb
      .from('payment')
      .select('payment_id')
      .eq('bill_id', actualBillId)
      .eq('payment_status', 'pending')
      .order('payment_id', { ascending: false })
      .limit(1)
      .maybeSingle();

        const cashierName = await this.currentStaffName();

    const paymentFields = {
      bill_id: actualBillId,
      payment_method: paymentMethod,
      payment_status: 'completed',
      paid_at: now,
      cashier_name: cashierName,
    };

    const { data: payment, error } = pending
      ? await this.sb
          .from('payment')
          .update(paymentFields)
          .eq('payment_id', pending.payment_id)
          .select()
          .single()
      : await this.sb
          .from('payment')
          .insert(paymentFields)
          .select()
          .single();

    if (error) throw error;

    const tx: Transaction = {
      id: String(payment.payment_id),
      billId: String(actualBillId),
      orderType: bill.orderType,
      tableLabel: bill.tableLabel,
      items: bill.items,
      subtotal: bill.subtotal,
      serviceCharge: bill.serviceCharge,
      discountAmount: bill.discountAmount,
      total: bill.total,
      amountTendered,
      change: Math.max(0, amountTendered - bill.total),
      paymentMethod,
      settledAt: new Date(now),
            cashier: cashierName,
    };

    this.transactions.update(
      (previous) => [tx, ...previous],
    );

    this.bills.update(
      (previous) =>
        previous.map((entry) =>
          entry.id === billId
            ? { ...entry, status: 'settled' }
            : entry,
        ),
    );

    return tx;
  }

  

  // --------------------------------------------------
  // VOID BILL
  // --------------------------------------------------

  async voidBill(billId: string): Promise<void> {
    const { error } = await this.sb
      .from('orders')
      .delete()
      .eq('order_id', billId);

    if (error) throw error;

    this.bills.update(
      (previous) =>
        previous.filter((bill) => bill.id !== billId),
    );
  }

  // --------------------------------------------------
  // REFUND TRANSACTION
  // --------------------------------------------------

  async refundTransaction(
    tx: Transaction,
    input: {
      type: 'full' | 'partial';
      items: {
        orderItemId: number;
        quantity: number;
        amount: number;
      }[];
      amount: number;
      reason: string;
      approvedBy?: string;
    },
  ): Promise<void> {
        const processedBy =
      input.approvedBy ?? (await this.currentStaffName());

    const { error } = await this.sb.rpc('process_refund', {
      p_bill_id: Number(tx.billId),
      p_type: input.type,
      p_amount: input.amount,
      p_reason: input.reason,
      p_approved_by: processedBy,

      p_items: input.items.map((item) => ({
        order_item_id: item.orderItemId,
        quantity: item.quantity,
        amount: item.amount,
      })),
    });
    if (error) throw error;

    await this.loadTransactions();
  }


  // --------------------------------------------------
  // APPLY DISCOUNT
  // --------------------------------------------------

  async applyDiscount(
    billId: string,
    input: {
      type: DiscountType;
      percent: number;
      customerName?: string;
      idNumber?: string;
      appliedBy?: string;
    },
  ): Promise<void> {
    const { data: billData, error: billError } = await this.sb
      .from('bill')
      .select('*')
      .eq('order_id', billId)
      .single();

    if (billError || !billData) {
      throw new Error('Bill not found.');
    }

    const { data: orderData } = await this.sb
      .from('orders')
      .select('subtotal')
      .eq('order_id', billId)
      .single();

    const subtotal = Number(orderData?.subtotal ?? 0);

    const discountAmount = Math.round(
      (subtotal * input.percent) / 100,
    );

    const taxBase = subtotal - discountAmount;
    const newServiceCharge = Math.round(taxBase * 0.05);

    const { error: updateError } = await this.sb
      .from('bill')
      .update({
        discount_amount: discountAmount,
        total_amount: taxBase + newServiceCharge,
      })
      .eq('order_id', billId);

    if (updateError) throw updateError;

    await this.sb
      .from('discount_audit')
      .insert({
        bill_id: billData.bill_id || billId,
        action: 'applied',

        discount_type: input.type,

        label:
          input.type === 'senior'
            ? 'Senior Citizen'
            : input.type === 'pwd'
              ? 'PWD Discount'
              : 'Custom Discount',

        percent: input.percent,
        amount: discountAmount,
        customer_name: input.customerName ?? null,
        id_number: input.idNumber ?? null,
                applied_by: input.appliedBy ?? (await this.currentStaffName()),
      });

    await this.loadOpenBills();
    await this.loadDiscountAudit();
  }

  // --------------------------------------------------
  // REMOVE DISCOUNT
  // --------------------------------------------------

    async removeDiscount(
    billId: string,
    removedBy?: string,
  ): Promise<void> {
    const { data: billData, error: billError } = await this.sb
      .from('bill')
      .select('*')
      .eq('order_id', billId)
      .single();

    if (billError || !billData) {
      throw new Error('Bill not found.');
    }

    const { data: orderData } = await this.sb
      .from('orders')
      .select('subtotal')
      .eq('order_id', billId)
      .single();

    const subtotal = Number(orderData?.subtotal ?? 0);
    const newServiceCharge = Math.round(subtotal * 0.05);

    const { error: updateError } = await this.sb
      .from('bill')
      .update({
        discount_amount: 0,
        total_amount: subtotal + newServiceCharge,
      })
      .eq('order_id', billId);

    if (updateError) throw updateError;

    await this.sb
      .from('discount_audit')
      .insert({
        bill_id: billData.bill_id || billId,
        action: 'removed',
        discount_type: 'none',
        label: 'Discount Removed',
        percent: 0,
        amount: 0,
                applied_by: removedBy ?? (await this.currentStaffName()),
      });

    await this.loadOpenBills();
    await this.loadDiscountAudit();
  }

  // --------------------------------------------------
  // FETCH TRANSACTIONS FOR A DATE RANGE
  // --------------------------------------------------

  async fetchTransactionsBetween(
    startDate: string,
    endDate: string,
  ): Promise<Transaction[]> {
    const pageSize = 500;
    const txns: Transaction[] = [];

    for (
      let offset = 0;
      ;
      offset += pageSize
    ) {
      const { data, error } = await this.sb
        .from('payment')
        .select(PAYMENT_SELECT)
        .in('payment_status', ['completed', 'verified'])
        .gte(
          'paid_at',
          `${startDate}T00:00:00+08:00`,
        )
        .lt(
          'paid_at',
          `${endDate}T00:00:00+08:00`,
        )
        .order('paid_at', { ascending: true })
        .order('payment_id', { ascending: true })
        .range(offset, offset + pageSize - 1);

      if (error) throw error;

      const page = data ?? [];

      txns.push(
        ...page.map(this.mapPayment),
      );

      if (page.length < pageSize) {
        return txns;
      }
    }
  }

  // --------------------------------------------------
  // BUILD DAILY / MONTHLY REPORT
  // --------------------------------------------------

  async buildReport(
    type: 'daily' | 'monthly',
    value: string,
  ): Promise<PeriodReport> {
    const validFormat = type === 'daily'
      ? /^\d{4}-\d{2}-\d{2}$/.test(value)
      : /^\d{4}-\d{2}$/.test(value);

    if (!validFormat) {
      throw new Error(
        type === 'daily'
          ? 'Pick a valid date.'
          : 'Pick a valid month.',
      );
    }

    const start = type === 'daily'
      ? value
      : `${value}-01`;

    const date = new Date(`${start}T00:00:00Z`);

    if (
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== start
    ) {
      throw new Error(
        type === 'daily'
          ? 'Pick a valid date.'
          : 'Pick a valid month.',
      );
    }

    const end = type === 'daily'
      ? addDays(start, 1)
      : nextMonthStart(value);

    const txns = await this.fetchTransactionsBetween(
      start,
      end,
    );

    const sales = summarize(txns);

    const perDay = new Map<
      string,
      { transactions: number; netSales: number }
    >();

    for (const txn of txns) {
      const key = manilaDate(txn.settledAt);

      const row = perDay.get(key) ?? {
        transactions: 0,
        netSales: 0,
      };

      row.transactions++;

      row.netSales +=
        txn.total - (txn.refundedAmount ?? 0);

      perDay.set(key, row);
    }

    const label = date.toLocaleDateString(
      'en-PH',
      type === 'daily'
        ? {
            weekday: 'long',
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            timeZone: MANILA_TIME_ZONE,
          }
        : {
            year: 'numeric',
            month: 'long',
            timeZone: MANILA_TIME_ZONE,
          },
    );

    return {
      type,
      key: value,
      label,

      totalTransactions: txns.length,

      grossSales: sales.grossSales,
      totalDiscounts: sales.totalDiscounts,
      totalRefunds: sales.totalRefunds,
      netSales: sales.totalSales,

      cashSales: sales.totalCash,
      ewalletSales: sales.totalEwallet,
      serviceCharges: sales.serviceCharges,

      days: [...perDay]
        .map(([businessDate, row]) => ({
          date: businessDate,
          ...row,
        }))
        .sort((a, b) =>
          a.date.localeCompare(b.date),
        ),

      txns,
    };
  }

  // --------------------------------------------------
  // CLOSE DAY
  // --------------------------------------------------

  // Supports the old (actualCash, closedBy) call.
  async closeDay(
    actualCash: number,
    closedBy?: string,
  ): Promise<DayClosing>;

  // Supports the new (actualCash, notes, denominations, closedBy) call.
  async closeDay(
    actualCash: number,
    notes: string,
    denominations: Record<number, number>,
    closedBy?: string,
  ): Promise<DayClosing>;

    async closeDay(
    actualCash: number,
    notesOrClosedBy?: string,
    denominations?: Record<number, number>,
    closedBy?: string,
  ): Promise<DayClosing> {
    if (
      !Number.isFinite(actualCash) ||
      actualCash < 0
    ) {
      throw new Error('Enter a valid cash count.');
    }

    const date = manilaToday();

    if (
      this.closings().some(
        (closing) => closing.businessDate === date,
      )
    ) {
      throw new Error('Today has already been closed.');
    }

    const notes = denominations
      ? (notesOrClosedBy ?? '').trim()
      : '';

        const cashier =
      (denominations ? closedBy : notesOrClosedBy) ||
      (await this.currentStaffName());

    // Check the database before processing the closing.
    const { data: existingClosing, error: checkError } =
      await this.sb
        .from('day_closings')
        .select('business_date')
        .eq('business_date', date)
        .maybeSingle();

    if (checkError) throw checkError;

    if (existingClosing) {
      await this.loadClosings();
      throw new Error('Today has already been closed.');
    }

    // Always fetch the complete records for the day.
    const [txns, movements] = await Promise.all([
      this.fetchTransactionsBetween(
        date,
        addDays(date, 1),
      ),
      this.fetchCashMovements(date),
    ]);

    const sales = summarize(txns);

    const { cashIn, cashOut } =
      summarizeCashMovements(movements);

    const openingBalance =
      this.cashDrawer().openingBalance;

    // Refunds do not reduce drawer cash.
    const expectedCash =
      openingBalance +
      sales.totalCash +
      cashIn -
      cashOut;

    const { data, error } = await this.sb
      .from('day_closings')
      .insert({
        business_date: date,

        total_transactions: txns.length,

        gross_sales: sales.grossSales,
        total_discounts: sales.totalDiscounts,
        total_refunds: sales.totalRefunds,
        service_charges: sales.serviceCharges,
        net_sales: sales.totalSales,

        cash_sales: sales.totalCash,
        ewallet_sales: sales.totalEwallet,

        cash_in: cashIn,
        cash_out: cashOut,

        opening_balance: openingBalance,
        expected_cash: expectedCash,
        actual_cash: actualCash,
        discrepancy: actualCash - expectedCash,

        open_bills: this.bills().filter(
          (bill) => bill.status === 'open',
        ).length,

        closed_by: cashier,
        notes: notes || null,
        denominations: denominations ?? {},
      })
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        await this.loadClosings();
        throw new Error('Today has already been closed.');
      }

      throw error;
    }

    const closing = this.mapClosing(data);

    this.closings.update((previous) => [
      closing,
      ...previous.filter(
        (entry) => entry.businessDate !== date,
      ),
    ]);

    return closing;
  }

  // --------------------------------------------------
  // CASH DRAWER
  // --------------------------------------------------

  async loadCashDrawer(): Promise<void> {
    // Existing placeholder.
  }
}
