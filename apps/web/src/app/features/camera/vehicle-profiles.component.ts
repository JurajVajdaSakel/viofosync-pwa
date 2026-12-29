import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import type { CameraVehicleDto } from '@viofosync/shared';
import { VsButtonComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-vehicle-profiles',
  imports: [FormsModule, VsButtonComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vs-card p-4 flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold">Vehicles &amp; Camera Profiles</h2>
          <p class="text-[11px] text-[var(--vs-muted)]">Switch active dashcam target or manage multiple vehicles</p>
        </div>
        <vs-button
          [label]="formOpen() ? 'Cancel' : 'Add Vehicle'"
          [icon]="formOpen() ? 'close' : 'plus'"
          size="sm"
          severity="secondary"
          tooltip="Add another vehicle/camera profile"
          (clicked)="toggleForm()"
        />
      </div>

      <div class="flex flex-wrap gap-2">
        @for (v of vehicles(); track v.id) {
          <div
            class="vs-surface-alt rounded-lg px-3 py-2 flex items-center gap-2 text-xs border"
            [class]="v.is_default ? 'border-[var(--vs-accent)]' : 'border-[var(--vs-border)]'"
          >
            <span class="h-2.5 w-2.5 rounded-full shrink-0" [style.background]="v.color"></span>
            <span class="font-medium">{{ v.name }}</span>
            @if (v.plate) {
              <span class="font-mono text-[10px] text-[var(--vs-muted)]">{{ v.plate }}</span>
            }
            @if (v.is_default) {
              <vs-tag severity="success" value="Active" tooltip="Currently active sync & control target" />
            } @else {
              <vs-button label="Activate" size="xs" tooltip="Switch active dashcam sync to this vehicle" (clicked)="activate(v.id)" />
              <vs-button icon="trash" size="xs" severity="danger" tooltip="Delete this vehicle profile" ariaLabel="Delete vehicle" (clicked)="remove(v.id)" />
            }
          </div>
        }
      </div>

      @if (formOpen()) {
        <div class="grid sm:grid-cols-4 gap-2 pt-2 border-t border-[var(--vs-border)] text-xs">
          <input type="text" [(ngModel)]="draftName" placeholder="Vehicle name (e.g. Civic)" class="vs-input" />
          <input type="text" [(ngModel)]="draftPlate" placeholder="Plate (optional)" class="vs-input" />
          <input type="text" [(ngModel)]="draftAddress" placeholder="Camera IP (e.g. 192.168.1.254)" class="vs-input" />
          <div class="flex items-center gap-2">
            <input type="color" [(ngModel)]="draftColor" aria-label="Vehicle badge color" vsTooltip="Badge color for this vehicle" class="h-8 w-10 rounded cursor-pointer border border-[var(--vs-border)] bg-transparent" />
            <vs-button label="Save" size="sm" class="flex-1" [fluid]="true" tooltip="Create vehicle profile" (clicked)="create()" />
          </div>
        </div>
      }
    </div>
  `,
})
export class VehicleProfilesComponent implements OnInit {
  private readonly http = inject(HttpClient);
  readonly vehicles = signal<CameraVehicleDto[]>([]);
  readonly formOpen = signal(false);
  readonly activeChanged = output<void>();

  draftName = '';
  draftPlate = '';
  draftAddress = '';
  draftColor = '#3b82f6';

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  async load(): Promise<void> {
    const res = await firstValueFrom(this.http.get<{ cameras: CameraVehicleDto[] }>('/api/cameras'));
    this.vehicles.set(res.cameras);
  }

  toggleForm(): void {
    this.formOpen.update((v) => !v);
  }

  async create(): Promise<void> {
    if (!this.draftName.trim()) return;
    await firstValueFrom(
      this.http.post('/api/cameras', {
        name: this.draftName.trim(),
        plate: this.draftPlate.trim() || null,
        color: this.draftColor,
        address_primary: this.draftAddress.trim() || null,
      }),
    );
    this.draftName = '';
    this.draftPlate = '';
    this.draftAddress = '';
    this.formOpen.set(false);
    await this.load();
  }

  async activate(id: number): Promise<void> {
    await firstValueFrom(this.http.post(`/api/cameras/${id}/activate`, {}));
    await this.load();
    this.activeChanged.emit();
  }

  async remove(id: number): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/cameras/${id}`));
    await this.load();
  }
}
