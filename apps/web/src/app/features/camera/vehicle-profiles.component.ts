import { ChangeDetectionStrategy, Component, OnInit, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SYNC_SCOPES, type CameraVehicleDto, type SyncScope } from '@viofosync/shared';
import { apiErrorMsg } from '../../core/format';
import { VehiclesStore } from '../../core/vehicles.store';
import { VsButtonComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';

interface VehicleDraft {
  name: string;
  plate: string;
  color: string;
  address_primary: string;
  address_fallback: string;
  primary_scope: SyncScope;
  alternative_scope: SyncScope;
  primary_gps_triage: boolean;
  alternative_gps_triage: boolean;
  retention_max_days: number;
  retention_quota_gb: number;
  delete_after_download: boolean;
  delete_ro_after_download: boolean;
}

const DEFAULT_DRAFT: VehicleDraft = {
  name: '',
  plate: '',
  color: '#3b82f6',
  address_primary: '',
  address_fallback: '',
  primary_scope: 'everything',
  alternative_scope: 'everything',
  primary_gps_triage: false,
  alternative_gps_triage: false,
  retention_max_days: 0,
  retention_quota_gb: 0,
  delete_after_download: false,
  delete_ro_after_download: false,
};

@Component({
  selector: 'vs-vehicle-profiles',
  imports: [FormsModule, VsButtonComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-4 flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold">Vehicles &amp; Camera Profiles</h2>
          <p class="text-[11px] text-[var(--vs-muted)]">All configured vehicles sync round-robin with per-vehicle scope and retention</p>
        </div>
        <vs-button
          [label]="formOpen() ? 'Cancel' : 'Add Vehicle'"
          [icon]="formOpen() ? 'close' : 'plus'"
          size="sm"
          severity="secondary"
          tooltip="Add another vehicle/camera profile"
          (clicked)="toggleAddForm()"
        />
      </div>

      @if (error(); as err) {
        <div role="alert" class="rounded-lg border border-[var(--vs-danger)]/50 bg-[var(--vs-danger)]/10 px-3 py-2 text-xs text-[var(--vs-danger)]">
          {{ err }}
        </div>
      }

      <div class="flex flex-wrap gap-2">
        @for (v of vehiclesStore.vehicles(); track v.id) {
          <div
            class="vs-surface-alt rounded-lg px-3 py-2 flex flex-wrap items-center gap-2 text-xs border"
            [class]="v.is_default ? 'border-[var(--vs-accent)]' : 'border-[var(--vs-border)]'"
          >
            <span class="h-2.5 w-2.5 rounded-full shrink-0" [style.background]="v.color"></span>
            <div class="flex flex-col">
              <div class="flex items-center gap-1.5">
                <span class="font-medium">{{ v.name }}</span>
                @if (v.plate) {
                  <span class="font-mono text-[10px] text-[var(--vs-muted)]">{{ v.plate }}</span>
                }
              </div>
              <div class="text-[10px] text-[var(--vs-muted)] flex flex-wrap gap-x-2">
                <span>{{ v.address_primary || 'No IP' }}</span>
                @if (v.address_fallback) {
                  <span>fb: {{ v.address_fallback }}</span>
                }
                @if (v.retention_max_days > 0) {
                  <span>{{ v.retention_max_days }}d</span>
                }
                @if (v.retention_quota_gb > 0) {
                  <span>{{ v.retention_quota_gb }} GB</span>
                }
              </div>
            </div>
            @if (v.is_default) {
              <vs-tag severity="success" value="Active" tooltip="Currently active live control target" />
            } @else {
              <vs-button label="Activate" size="xs" tooltip="Switch live camera control to this vehicle" (clicked)="activate(v.id)" />
            }
            <vs-button
              icon="pencil"
              size="xs"
              severity="secondary"
              tooltip="Edit vehicle profile"
              ariaLabel="Edit vehicle"
              (clicked)="openEdit(v)"
            />
            @if (!v.is_default) {
              <vs-button
                icon="trash"
                size="xs"
                severity="danger"
                tooltip="Delete this vehicle profile"
                ariaLabel="Delete vehicle"
                (clicked)="remove(v.id)"
              />
            }
          </div>
        }
      </div>

      @if (formOpen()) {
        <form (ngSubmit)="save()" class="flex flex-col gap-3 pt-3 border-t border-[var(--vs-border)] text-xs">
          <div class="font-medium text-[var(--vs-fg)]">
            {{ editingId() === null ? 'Add Vehicle Profile' : 'Edit Vehicle Profile' }}
          </div>

          <div class="grid sm:grid-cols-2 lg:grid-cols-5 gap-2">
            <label class="flex flex-col gap-1">
              <span class="text-[11px] text-[var(--vs-muted)]">Name</span>
              <input type="text" name="name" [(ngModel)]="draft.name" required placeholder="Civic" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[11px] text-[var(--vs-muted)]">Plate</span>
              <input type="text" name="plate" [(ngModel)]="draft.plate" placeholder="Optional" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[11px] text-[var(--vs-muted)]">Primary Camera IP</span>
              <input type="text" name="address_primary" [(ngModel)]="draft.address_primary" placeholder="192.168.1.254" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[11px] text-[var(--vs-muted)]">Fallback IP</span>
              <input type="text" name="address_fallback" [(ngModel)]="draft.address_fallback" placeholder="Optional" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[11px] text-[var(--vs-muted)]">Color</span>
              <input
                type="color"
                name="color"
                [(ngModel)]="draft.color"
                aria-label="Vehicle badge color"
                vsTooltip="Badge color for this vehicle"
                class="h-8 w-full rounded cursor-pointer border border-[var(--vs-border)] bg-transparent"
              />
            </label>
          </div>

          <div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <label class="flex flex-col gap-1">
              <span class="text-[11px] text-[var(--vs-muted)]">Primary Sync Scope</span>
              <select name="primary_scope" [(ngModel)]="draft.primary_scope" class="vs-select">
                @for (s of scopes; track s) {
                  <option [value]="s">{{ s }}</option>
                }
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[11px] text-[var(--vs-muted)]">Fallback Sync Scope</span>
              <select name="alternative_scope" [(ngModel)]="draft.alternative_scope" class="vs-select">
                @for (s of scopes; track s) {
                  <option [value]="s">{{ s }}</option>
                }
              </select>
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[11px] text-[var(--vs-muted)]">Retention Max Days (0 = global)</span>
              <input type="number" name="retention_max_days" min="0" max="3650" [(ngModel)]="draft.retention_max_days" class="vs-input" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[11px] text-[var(--vs-muted)]">Retention Quota GB (0 = global)</span>
              <input type="number" name="retention_quota_gb" min="0" max="1048576" [(ngModel)]="draft.retention_quota_gb" class="vs-input" />
            </label>
          </div>

          <div class="flex flex-wrap items-center gap-4">
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" name="primary_gps_triage" [(ngModel)]="draft.primary_gps_triage" />
              <span>Primary GPS triage</span>
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" name="alternative_gps_triage" [(ngModel)]="draft.alternative_gps_triage" />
              <span>Fallback GPS triage</span>
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" name="delete_after_download" [(ngModel)]="draft.delete_after_download" />
              <span>Delete after download</span>
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" name="delete_ro_after_download" [(ngModel)]="draft.delete_ro_after_download" />
              <span>Delete RO after download</span>
            </label>
          </div>

          <div class="flex items-center gap-2 justify-end">
            <vs-button label="Cancel" size="sm" severity="secondary" (clicked)="cancelForm()" />
            <vs-button
              [label]="editingId() === null ? 'Create Vehicle' : 'Save Changes'"
              type="submit"
              size="sm"
              [loading]="saving()"
              tooltip="Save vehicle profile"
            />
          </div>
        </form>
      }
    </div>
  `,
})
export class VehicleProfilesComponent implements OnInit {
  readonly vehiclesStore = inject(VehiclesStore);
  readonly formOpen = signal(false);
  readonly editingId = signal<number | null>(null);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly activeChanged = output<void>();
  readonly scopes = SYNC_SCOPES;

  draft: VehicleDraft = { ...DEFAULT_DRAFT };

  async ngOnInit(): Promise<void> {
    await this.vehiclesStore.load();
  }

  toggleAddForm(): void {
    if (this.formOpen()) {
      this.cancelForm();
      return;
    }
    this.editingId.set(null);
    this.draft = { ...DEFAULT_DRAFT };
    this.formOpen.set(true);
  }

  openEdit(v: CameraVehicleDto): void {
    this.editingId.set(v.id);
    this.draft = {
      name: v.name,
      plate: v.plate ?? '',
      color: v.color,
      address_primary: v.address_primary ?? '',
      address_fallback: v.address_fallback ?? '',
      primary_scope: v.primary_scope,
      alternative_scope: v.alternative_scope,
      primary_gps_triage: v.primary_gps_triage,
      alternative_gps_triage: v.alternative_gps_triage,
      retention_max_days: v.retention_max_days,
      retention_quota_gb: v.retention_quota_gb,
      delete_after_download: v.delete_after_download,
      delete_ro_after_download: v.delete_ro_after_download,
    };
    this.formOpen.set(true);
  }

  cancelForm(): void {
    this.formOpen.set(false);
    this.editingId.set(null);
  }

  async save(): Promise<void> {
    const name = this.draft.name.trim();
    if (!name) return;
    this.saving.set(true);
    this.error.set(null);
    const payload = {
      name,
      plate: this.draft.plate.trim() || null,
      color: this.draft.color,
      address_primary: this.draft.address_primary.trim() || null,
      address_fallback: this.draft.address_fallback.trim() || null,
      primary_scope: this.draft.primary_scope,
      alternative_scope: this.draft.alternative_scope,
      primary_gps_triage: this.draft.primary_gps_triage,
      alternative_gps_triage: this.draft.alternative_gps_triage,
      retention_max_days: Math.max(0, Number(this.draft.retention_max_days) || 0),
      retention_quota_gb: Math.max(0, Number(this.draft.retention_quota_gb) || 0),
      delete_after_download: this.draft.delete_after_download,
      delete_ro_after_download: this.draft.delete_ro_after_download,
    };
    try {
      const editId = this.editingId();
      if (editId === null) {
        await this.vehiclesStore.create(payload);
      } else {
        const wasActive = this.vehiclesStore.activeVehicle()?.id === editId;
        await this.vehiclesStore.update(editId, payload);
        if (wasActive) this.activeChanged.emit();
      }
      this.cancelForm();
    } catch (err) {
      this.error.set(apiErrorMsg(err, 'Failed to save vehicle profile'));
    } finally {
      this.saving.set(false);
    }
  }

  async activate(id: number): Promise<void> {
    this.error.set(null);
    try {
      await this.vehiclesStore.activate(id);
      this.activeChanged.emit();
    } catch (err) {
      this.error.set(apiErrorMsg(err, 'Failed to activate vehicle profile'));
    }
  }

  async remove(id: number): Promise<void> {
    this.error.set(null);
    try {
      await this.vehiclesStore.remove(id);
    } catch (err) {
      this.error.set(apiErrorMsg(err, 'Failed to delete vehicle profile'));
    }
  }
}
