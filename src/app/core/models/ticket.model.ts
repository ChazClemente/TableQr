export type TicketStage = 'Pending' | 'Preparing' | 'Ready' | 'Served';
export type TicketSource = 'QR' | 'POS';
export type TicketCategory =
  | 'SABAW'
  | 'ULAM'
  | 'KANIN & PANSIT'
  | 'PAMPAGANA'
  | 'INUMIN'
  | 'MERIENDA';

export interface KitchenTicketItem {
  ticketItemId: number;
  status: TicketStage;
  name: string;
  quantity: number;
  category: TicketCategory;
    /** menu.menu_id, used to deduct ingredients via recipe mapping. */
  menuItemId?: string;
  originalQuantity?: number;
  refundedQuantity?: number;
}

export interface KitchenTicket {
  id: string;
  source: TicketSource;
  location: string;
  submittedAt: Date;
  stage: TicketStage;
  stageChangedAt: Date;
  benchmarkMinutes: number;
  fireInSeconds: number;
  items: KitchenTicketItem[];
  isVoided?: boolean;
  cancellationAcknowledged?: boolean;
}