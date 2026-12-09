import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SupabaseService, type StaffProfile, type StaffRole } from '../../../store/supabase.service';
type Role = 'Admin' | 'Cashier' | 'Kitchen' | 'Waiter';
type Filter = 'all' | 'inactive' | 'pending' | StaffRole;

const ROLES: Role[] = ['Admin', 'Cashier', 'Kitchen', 'Waiter'];
const ROLE_TO_STAFF_ROLE: Record<Role, StaffRole> = {
  Admin: 'admin',
  Cashier: 'cashier',
  Kitchen: 'kitchen',
  Waiter: 'waiter',
};
const STAFF_ROLE_TO_ROLE: Record<StaffRole, Role> = {
  admin: 'Admin',
  cashier: 'Cashier',
  kitchen: 'Kitchen',
  waiter: 'Waiter', 
};

const ROLE_META: Record<Role, { bg: string; text: string; border: string; icon: string; permissions: string[] }> = {
  Admin: {
    bg: '#7A3B1E18', text: '#7A3B1E', border: '#7A3B1E50', icon: '👑',
    permissions: ['Manage staff and menu', 'View reports and audit log', 'Everything cashiers and kitchen can do'],
  },
  Cashier: {
    bg: '#4A7C5918', text: '#4A7C59', border: '#4A7C5950', icon: '🖥',
    permissions: ['Take payments and settle bills', 'Apply SC/PWD discounts', 'Print receipts', 'Close the day'],
  },
  Kitchen: {
    bg: '#D4A84318', text: '#8B6914', border: '#D4A84350', icon: '👨‍🍳',
    permissions: ['Kitchen display (KDS)', 'View menu list and availability'],
  },
    Waiter: {
    bg: '#2C608018', text: '#2C6080', border: '#2C608050', icon: '🛎',
    permissions: ['View orders and what is ready to serve'],
  },
};

interface UserForm {
  name: string;
  username: string;
  email: string;
  role: Role;
  active: boolean;
}

type SortField = 'role' | 'createdAt' | 'lastSignIn' | 'status';
type SortDir = 'asc' | 'desc';

@Component({
  selector: 'app-user-management',
  imports: [RouterLink, FormsModule, DatePipe],
  templateUrl: './user-management.html',
})
export class UserManagement implements OnInit, OnDestroy {
  private supabase = inject(SupabaseService);
  private cdr = inject(ChangeDetectorRef);
  private noticeTimer?: ReturnType<typeof setTimeout>;

  roles = ROLES;
  roleMeta = ROLE_META;
  sortFields: SortField[] = ['role', 'createdAt', 'lastSignIn', 'status'];
  filterOptions: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'admin', label: 'Admin' },
    { id: 'cashier', label: 'Cashier' },
    { id: 'kitchen', label: 'Kitchen' },
      { id: 'waiter', label: 'Waiter' },
    { id: 'pending', label: 'Pending' },
    { id: 'inactive', label: 'Inactive' },
  ];

  users: StaffProfile[] = [];
  currentUserId: string | null = null;
  accessGranted = false;
  loading = true;
  saving = false;
  busyUserId: string | null = null;
  error = '';
  notice = '';
  showForm = false;
  submitted = false;
  editId: string | null = null;
  confirmUser: StaffProfile | null = null;
  form: UserForm = this.blankForm();
  search = '';
  filter: Filter = 'all';
  sortField: SortField | null = null;
  sortDir: SortDir = 'asc';

  async ngOnInit() {
    await this.loadUsers();
  }

  ngOnDestroy() {
    clearTimeout(this.noticeTimer);
  }

  private blankForm(): UserForm {
    return { name: '', username: '', email: '', role: 'Cashier', active: true };
  }

  private showNotice(message: string, ms = 4000) {
    this.notice = message;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.notice = '';
      this.cdr.markForCheck();
    }, ms);
  }

  private clearNotice() {
    clearTimeout(this.noticeTimer);
    this.notice = '';
  }

  async loadUsers(clearNotice = true) {
    this.loading = true;
    this.error = '';
    this.accessGranted = false;
    if (clearNotice) this.clearNotice();
    try {
      const profile = await this.supabase.getCurrentStaffProfile();
      if (!profile) {
        this.currentUserId = null;
        this.error = 'Please sign in to manage staff.';
        return;
      }
      if (!profile.active || profile.role !== 'admin') {
        this.currentUserId = profile.id;
        this.error = 'Only active admins can open this page.';
        return;
      }
      this.currentUserId = profile.id;
      this.users = await this.supabase.listStaffProfiles();
      this.accessGranted = true;
    } catch (error) {
      this.error = this.errorMessage(error, 'Could not load staff.');
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }

  // ---------- list, filters, sorting ----------

  private matchesFilter(user: StaffProfile, filter: Filter) {
    if (filter === 'all') return true;
    if (filter === 'pending') return !!user.pending;
    if (filter === 'inactive') return !user.active && !user.pending;
    return user.role === filter;
  }

  countFor(filter: Filter) {
    return this.users.filter((user) => this.matchesFilter(user, filter)).length;
  }

  setFilter(filter: Filter) {
    this.filter = filter;
  }

  private statusRank(user: StaffProfile) {
    return user.pending ? 1 : user.active ? 2 : 0;
  }

  get filteredUsers() {
    const q = this.search.trim().toLowerCase();
    return this.users
      .filter((user) => this.matchesFilter(user, this.filter))
      .filter((user) => !q || [
        user.name, user.username, user.email, STAFF_ROLE_TO_ROLE[user.role],
        user.pending ? 'pending' : user.active ? 'active' : 'inactive',
      ].some((value) => (value ?? '').toLowerCase().includes(q)))
      .sort((a, b) => {
        if (!this.sortField) return 0;
        const direction = this.sortDir === 'asc' ? 1 : -1;
        if (this.sortField === 'role') {
          return STAFF_ROLE_TO_ROLE[a.role].localeCompare(STAFF_ROLE_TO_ROLE[b.role]) * direction;
        }
        if (this.sortField === 'createdAt') {
          return (a.createdAt.getTime() - b.createdAt.getTime()) * direction;
        }
        if (this.sortField === 'lastSignIn') {
          return ((a.lastSignInAt?.getTime() ?? 0) - (b.lastSignInAt?.getTime() ?? 0)) * direction;
        }
        return (this.statusRank(a) - this.statusRank(b)) * direction;
      });
  }

  sortLabel(field: SortField) {
    if (field === 'createdAt') return 'Joined';
    if (field === 'lastSignIn') return 'Last sign-in';
    return field.charAt(0).toUpperCase() + field.slice(1);
  }

  handleSort(field: SortField) {
    if (this.sortField === field) this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
    else {
      this.sortField = field;
      this.sortDir = 'asc';
    }
  }

  sortFromSelect(event: Event) {
    const value = (event.target as HTMLSelectElement).value as SortField | '';
    this.sortField = value || null;
    this.sortDir = 'asc';
  }

  lastSeenLabel(user: StaffProfile) {
    if (user.pending) return 'Not yet';
    const at = user.lastSignInAt;
    if (!at) return 'No record';
    const mins = Math.floor((Date.now() - at.getTime()) / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins} min ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} hr ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;
    return at.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  lastSeenTitle(user: StaffProfile) {
    return user.lastSignInAt
      ? user.lastSignInAt.toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })
      : '';
  }

  // ---------- safety checks ----------

  isCurrentUser(user: StaffProfile) {
    return user.id === this.currentUserId;
  }

  isLastActiveAdmin(user: StaffProfile) {
    return user.role === 'admin' && user.active
      && this.users.filter((u) => u.role === 'admin' && u.active).length <= 1;
  }

  toggleDisabled(user: StaffProfile) {
    return this.isCurrentUser(user) || this.isLastActiveAdmin(user) || this.busyUserId === user.id;
  }

  toggleTitle(user: StaffProfile) {
    if (this.isCurrentUser(user)) return 'You can\'t turn off your own account';
    if (this.isLastActiveAdmin(user)) return 'There must be at least one active admin';
    return null;
  }

  displayRole(user: StaffProfile): Role {
    return STAFF_ROLE_TO_ROLE[user.role];
  }

  // ---------- form ----------

  private editingUser() {
    return this.editId ? this.users.find((user) => user.id === this.editId) : undefined;
  }

  isEditingSelf() {
    return this.editId !== null && this.editId === this.currentUserId;
  }

  isEditingPending() {
    return !!this.editingUser()?.pending;
  }

  rolesLocked() {
    const user = this.editingUser();
    return this.isEditingSelf() || (!!user && this.isLastActiveAdmin(user));
  }

  statusLocked() {
    return this.rolesLocked() || this.isEditingPending();
  }

  get formErrors() {
    const f = this.form;
    const errors: { name?: string; username?: string; email?: string } = {};
    if (!f.name.trim()) errors.name = 'Enter the full name.';

    const username = f.username.trim().toLowerCase();
    if (username.length < 3 || username.length > 32) errors.username = 'Use 3 to 32 characters.';
    else if (!/^[a-z0-9._-]+$/.test(username)) errors.username = 'Use letters, numbers, dots, dashes, or underscores only.';
    else if (this.users.some((u) => u.id !== this.editId && (u.username ?? '').toLowerCase() === username)) {
      errors.username = 'This username is already taken.';
    }

    if (!this.editId) {
      const email = f.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email address.';
      else if (this.users.some((u) => (u.email ?? '').toLowerCase() === email)) {
        errors.email = 'This email is already registered.';
      }
    }
    return errors;
  }

  openNew() {
    this.editId = null;
    this.form = this.blankForm();
    this.error = '';
    this.submitted = false;
    this.clearNotice();
    this.showForm = true;
  }

  openEdit(user: StaffProfile) {
    this.editId = user.id;
    this.form = {
      name: user.name,
      username: user.username,
      email: user.email,
      role: STAFF_ROLE_TO_ROLE[user.role],
      active: user.active,
    };
    this.error = '';
    this.submitted = false;
    this.clearNotice();
    this.showForm = true;
  }

  async handleSave() {
    this.submitted = true;
    if (Object.keys(this.formErrors).length > 0) return;

    const form = this.form;
    this.saving = true;
    this.error = '';
    this.clearNotice();
    try {
      if (this.editId) {
        const existing = this.users.find((user) => user.id === this.editId);
        if (!existing) throw new Error('This staff member no longer exists. Please refresh.');
        if (this.rolesLocked()) form.role = STAFF_ROLE_TO_ROLE[existing.role];
        if (this.statusLocked()) form.active = existing.active;
        await this.supabase.updateStaffProfile(this.editId, {
          name: form.name,
          username: form.username,
          role: ROLE_TO_STAFF_ROLE[form.role],
          active: form.active,
        });
        this.showNotice('Changes saved.');
      } else {
        const invited = await this.supabase.inviteStaffUser({
          email: form.email.trim(),
          displayName: form.name.trim(),
          username: form.username.trim(),
          role: ROLE_TO_STAFF_ROLE[form.role],
        });
        this.showNotice(`Invitation sent to ${invited.email}. They need the link and the 6-digit code in the email.`, 8000);
      }
      this.showForm = false;
      await this.loadUsers(false);
    } catch (error) {
      this.error = this.errorMessage(error, 'Could not save changes.');
    } finally {
      this.saving = false;
      this.cdr.markForCheck();
    }
  }

  // ---------- enable / disable ----------

  askToggle(user: StaffProfile) {
    if (this.toggleDisabled(user) || this.busyUserId) return;
    if (user.active) this.confirmUser = user;
    else void this.toggleActive(user);
  }

  async confirmDisable() {
    const user = this.confirmUser;
    this.confirmUser = null;
    if (user) await this.toggleActive(user);
  }

  closeConfirm(event: MouseEvent) {
    if (event.target === event.currentTarget) this.confirmUser = null;
  }

  private async toggleActive(user: StaffProfile) {
    if (this.toggleDisabled(user) || this.busyUserId) return;
    this.busyUserId = user.id;
    this.error = '';
    this.clearNotice();
    try {
      await this.supabase.updateStaffProfile(user.id, {
        name: user.name,
        username: user.username,
        role: user.role,
        active: !user.active,
      });
      this.showNotice(`${user.name}'s account is now ${user.active ? 'inactive' : 'active'}.`);
      await this.loadUsers(false);
    } catch (error) {
      this.error = this.errorMessage(error, 'Could not change account status.');
    } finally {
      this.busyUserId = null;
      this.cdr.markForCheck();
    }
  }

  closeOnBackdrop(event: MouseEvent) {
    if (event.target === event.currentTarget && !this.saving) this.showForm = false;
  }

  private errorMessage(error: unknown, fallback: string) {
    if (error instanceof Error) return error.message;
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
      return error.message;
    }
    return fallback;
  }
}