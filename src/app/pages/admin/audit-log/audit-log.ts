import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { downloadFile } from '../../../shared/download';
import {
  SupabaseService,
  type AuditEventRecord,
  type AuditEventType,
  type AuditSeverity,
  type PaymentAuditRecord,
  type StaffProfile,
} from '../../../store/supabase.service';

type AuditAction = AuditEventType | 'payment';

const ACTION_META: Record<AuditAction, { label: string; icon: string; sev: AuditSeverity }> = {
  staff_signed_in:      { label: 'Staff Sign-in',      icon: '🔑', sev: 'info' },
  staff_signed_out:     { label: 'Staff Sign-out',     icon: '🚪', sev: 'info' },
  staff_invited:        { label: 'Staff Invited',      icon: '✉️', sev: 'info' },
  staff_profile_updated:{ label: 'Profile Updated',    icon: '✏️', sev: 'info' },
  staff_role_changed:   { label: 'Role Changed',       icon: '🛡', sev: 'critical' },
  staff_activated:      { label: 'Account Activated',  icon: '🔓', sev: 'warn' },
  staff_deactivated:    { label: 'Account Deactivated',icon: '🔒', sev: 'critical' },
  price_change:         { label: 'Price Change',       icon: '💰', sev: 'warn' },
  menu_add:             { label: 'Menu Item Added',    icon: '➕', sev: 'info' },
  menu_delete:          { label: 'Menu Item Deleted',  icon: '🗑', sev: 'critical' },
  bill_void:            { label: 'Bill Void',          icon: '❌', sev: 'critical' },
  discount_applied:     { label: 'Discount Applied',   icon: '🏷', sev: 'warn' },
  payment:            { label: 'Payment Received',   icon: '💵', sev: 'info' },
};

const SEV_STYLE = {
  info:     { bg: '#F4ECD8', text: '#9B7B5A', border: '#C4A882' },
  warn:     { bg: '#D4A84312', text: '#8B6914', border: '#D4A84350' },
  critical: { bg: '#C0392B12', text: '#C0392B', border: '#C0392B50' },
};

const ALL_ACTIONS = Object.keys(ACTION_META) as AuditAction[];
const PAGE_SIZE = 15;

interface DisplayAuditEvent {
  id: string;
  action: AuditAction;
  userId: string | null;
  userName: string;
  detail: string;
  at: Date;
  severity: AuditSeverity;
}

@Component({
  selector: 'app-audit-log',
  imports: [RouterLink, FormsModule],
  templateUrl: './audit-log.html',
})
export class AuditLog implements OnInit {
  private supabase = inject(SupabaseService);
  private cdr = inject(ChangeDetectorRef);
private requestId = 0;
  actionMeta = ACTION_META;
  sevStyle = SEV_STYLE;
  allActions = ALL_ACTIONS;
  summary: [AuditSeverity, string][] = [['info', 'Informational'], ['warn', 'Warnings'], ['critical', 'Critical']];

  events: DisplayAuditEvent[] = [];
  users: StaffProfile[] = [];
  counts: Record<AuditSeverity, number> = { info: 0, warn: 0, critical: 0 };
  totalCount = 0;
  pageCount = 0;
  loading = true;
  exporting = false;
  accessGranted = false;
  error = '';

  filterSev: AuditSeverity | 'all' = 'all';
  filterAction: AuditAction  | 'all' = 'all';
  filterUser = 'all';
  search = '';
  page = 0;

  async ngOnInit() {
    await this.load();
  }

  async load() {
    this.loading = true;
    this.error = '';
    this.accessGranted = false;
    try {
      const profile = await this.supabase.getCurrentStaffProfile();
      if (!profile) {
        this.error = 'Please sign in to view the audit log.';
        return;
      }
      if (!profile.active || profile.role !== 'admin') {
        this.error = 'Only active admins can view the audit log.';
        return;
      }
      this.accessGranted = true;
      this.users = await this.supabase.listStaffProfiles();
      await this.loadPage(0);
    } catch (error) {
      this.error = this.errorMessage(error, 'Could not load the audit log.');
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }

  get paginated() { return this.events; }
  get totalPages() { return this.pageCount; }

  count(severity: AuditSeverity) { return this.counts[severity]; }

  toggleSev(severity: AuditSeverity) {
    this.filterSev = this.filterSev === severity ? 'all' : severity;
    void this.loadPage(0);
  }
  clearFilters() {
  this.filterSev = 'all';
  this.filterAction = 'all';
  this.filterUser = 'all';
  this.search = '';
  void this.loadPage(0);
}

async loadPage(page: number) {
  if (!this.accessGranted) return;
  const myRequest = ++this.requestId;
  this.page = page;
  this.loading = true;
  this.error = '';
  try {
    const auditFilters = {
      severity: this.filterSev,
      eventType: this.filterAction === 'payment' ? 'all' as const : this.filterAction,
      actorUserId: this.filterUser,
      search: this.search,
    };
    const paymentsAllowed =
      (this.filterAction === 'all' || this.filterAction === 'payment') &&
      (this.filterSev === 'all' || this.filterSev === 'info') &&
      this.filterUser === 'all';
    const paymentsOnly = this.filterAction === 'payment';
    const searchTerms = this.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matchesSearch = (e: DisplayAuditEvent) =>
      searchTerms.every((t) => e.detail.toLowerCase().includes(t) || e.userName.toLowerCase().includes(t));

    const [counts, paymentTotal] = await Promise.all([
      this.supabase.getAuditCounts(),
      this.supabase.getPaymentCount(),
    ]);

    let events: DisplayAuditEvent[] = [];
    let total = 0;
    let pages = 0;

    const loadPaymentsOnly = async () => {
      if (searchTerms.length) {
        const all = await this.supabase.getPaymentEvents({ limit: 1000 });
        const filtered = all.map((p) => this.paymentToDisplay(p)).filter(matchesSearch);
        total = filtered.length;
        events = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
      } else {
        const rows = await this.supabase.getPaymentEvents({ limit: PAGE_SIZE, offset: page * PAGE_SIZE });
        total = paymentTotal;
        events = rows.map((p) => this.paymentToDisplay(p));
      }
      pages = Math.ceil(total / PAGE_SIZE);
    };

    if (paymentsOnly) {
      await loadPaymentsOnly();
    } else {
      const result = await this.supabase.getAuditLogPage(page, PAGE_SIZE, auditFilters);
      if (myRequest !== this.requestId) return;
      if (paymentsAllowed && result.totalCount === 0) {
        await loadPaymentsOnly();
      } else {
        const auditEvents = result.events.map((event) => this.toDisplayEvent(event));
        let merged = auditEvents;
        total = result.totalCount;
        pages = Math.ceil(result.totalCount / PAGE_SIZE);
        if (paymentsAllowed && auditEvents.length) {
          const isFirst = page === 0;
          const isLast = (page + 1) * PAGE_SIZE >= result.totalCount;
          const rows = await this.supabase.getPaymentEvents({
            to: isFirst ? undefined : auditEvents[0].at,
            from: isLast ? undefined : auditEvents[auditEvents.length - 1].at,
            limit: 1000,
          });
          const payments = rows.map((p) => this.paymentToDisplay(p)).filter(matchesSearch);
          merged = [...auditEvents, ...payments].sort((a, b) => b.at.getTime() - a.at.getTime());
          total += searchTerms.length ? payments.length : paymentTotal;
        }
        events = merged;
      }
    }
    if (myRequest !== this.requestId) return;
    this.events = events;
    this.totalCount = total;
    this.pageCount = pages;
    this.counts = { ...counts, info: counts.info + paymentTotal };
  } catch (error) {
    if (myRequest !== this.requestId) return;
    this.error = this.errorMessage(error, 'Could not load the audit log.');
  } finally {
    if (myRequest === this.requestId) this.loading = false;
    this.cdr.markForCheck();
  }
}
  private paymentToDisplay(p: PaymentAuditRecord): DisplayAuditEvent {
    const methodLabels: Record<string, string> = { gcash: 'GCash', maya: 'Maya', paymaya: 'Maya', qrph: 'QR Ph' };
    const via = p.channel === 'cashier'
      ? 'Cashier (Cash)'
      : `QR${methodLabels[p.method] ? ` (${methodLabels[p.method]})` : ''}`;
    const bill = p.billId != null ? `Bill #${p.billId}` : 'Bill #N/A';
    const amount = p.amount !== null
      ? ` · ${new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(p.amount)}`
      : '';
    return {
      id: `payment-${p.id}`,
      action: 'payment',
      userId: null,
      userName: p.channel === 'cashier' ? 'Cashier' : 'Customer (QR)',
      detail: `Paid via ${via} · ${bill}${amount}`,
      at: p.paidAt,
      severity: 'info',
    };
  }

  formatTime(date: Date) {
    return date.toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  async handleExport() {
    this.exporting = true;
    this.error = '';
    try {
      const records = await this.supabase.exportAuditLog({
        severity: this.filterSev,
                eventType: this.filterAction === 'payment' ? 'all' : this.filterAction,
        actorUserId: this.filterUser,
        search: this.search,
      });
      const csv = [
        'ID,Action,Actor,Subject,Detail,Event Data,Severity,Timestamp',
        ...records.map((event) => [
          event.id,
          ACTION_META[event.eventType].label,
          event.actorName,
          event.subjectName ?? '',
          event.summary,
          JSON.stringify(event.details),
          event.severity,
          event.createdAt.toISOString(),
        ].map((value) => this.csvCell(value)).join(',')),
      ].join('\r\n');
      downloadFile(csv, 'audit-log.csv', 'text/csv');
    } catch (error) {
      this.error = this.errorMessage(error, 'Could not export the audit log.');
    } finally {
      this.exporting = false;
      this.cdr.markForCheck();
    }
  }

  private toDisplayEvent(event: AuditEventRecord): DisplayAuditEvent {
    const fieldLabels: Record<string, string> = {
  display_name: 'Name',
  username: 'Username',
  role: 'Role',
};
    const changes = Object.entries(event.details)
  .filter((entry): entry is [string, { old: unknown; new: unknown }] =>
    typeof entry[1] === 'object' && entry[1] !== null && 'old' in entry[1] && 'new' in entry[1])
  .filter(([field]) => field in fieldLabels)
  .map(([field, values]) => `${fieldLabels[field]}: ${String(values.old)} → ${String(values.new)}`);
    return {
      id: event.id,
      action: event.eventType,
      userId: event.actorUserId,
      userName: event.actorName === 'Unattributed database operation' ? 'System' : event.actorName,
      detail: changes.length ? `${event.summary} (${changes.join('; ')})` : event.summary,
      at: event.createdAt,
      severity: event.severity,
    };
  }

  private csvCell(value: string) {
    const safeValue = /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value;
    return `"${safeValue.replaceAll('"', '""')}"`;
  }

  private errorMessage(error: unknown, fallback: string) {
    if (error instanceof Error) return error.message;
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
      return error.message;
    }
    return fallback;
  }
}