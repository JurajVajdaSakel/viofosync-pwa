import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type {
  CameraVehicleDto,
  QueueSortMode,
  QueueStateFilter,
  QueueSummaryDto,
} from '@viofosync/shared';
import { VsButtonComponent, VsIconComponent, VsTooltipDirective } from '../../shared/ui';
import { QUEUE_TABS, countForTab } from './queue-helpers';

@Component({
  selector: 'vs-queue-toolbar',
  imports: [FormsModule, VsButtonComponent, VsIconComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col gap-3">
      <div class="flex items-center gap-1.5 overflow-x-auto pb-0.5" role="tablist" aria-label="Queue status filter">
        @for (tab of tabViewModels(); track tab.id) {
          <button
            type="button"
            role="tab"
            [attr.aria-selected]="tab.active"
            (click)="selectTab.emit(tab.id)"
            class="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer shrink-0"
            [class]="tab.btnClass"
          >
            <span>{{ tab.label }}</span>
            <span class="rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums" [class]="tab.badgeClass">
              {{ tab.count }}
            </span>
          </button>
        }
      </div>

      <div class="vs-card p-3 flex flex-col gap-2.5">
        <div class="flex flex-wrap items-center gap-2">
          <div class="relative flex items-center">
            <input
              type="text"
              [ngModel]="search()"
              (ngModelChange)="searchChange.emit($event)"
              placeholder="Search filename..."
              aria-label="Search queue by filename"
              class="vs-input w-56 pr-7"
              vsTooltip="Filter queue entries by filename"
            />
            @if (search()) {
              <button
                type="button"
                (click)="clearSearch.emit()"
                aria-label="Clear search"
                class="absolute right-1.5 p-0.5 rounded text-[var(--vs-muted)] hover:text-[var(--vs-fg)] cursor-pointer"
              >
                <vs-icon name="close" [size]="12" />
              </button>
            }
          </div>

          @if (vehicles().length > 1) {
            <select
              [ngModel]="selectedVehicleId()"
              (ngModelChange)="selectVehicle.emit($event)"
              class="vs-select max-w-[160px]"
              vsTooltip="Filter queue by vehicle"
              aria-label="Filter queue by vehicle"
            >
              <option [ngValue]="null">All vehicles</option>
              @for (v of vehicles(); track v.id) {
                <option [ngValue]="v.id">{{ v.name }}</option>
              }
            </select>
          }

          <vs-button label="Driving" size="xs" [severity]="showDriving() ? 'primary' : 'secondary'" tooltip="Show normal driving clips" (clicked)="toggleKind.emit('driving')" />
          <vs-button label="Parking" size="xs" [severity]="showParking() ? 'primary' : 'secondary'" tooltip="Show parking mode clips" (clicked)="toggleKind.emit('parking')" />
          <vs-button label="RO" size="xs" [severity]="showRo() ? 'primary' : 'secondary'" tooltip="Show locked read-only event clips" (clicked)="toggleKind.emit('ro')" />

          @if (heldLabel(); as label) {
            <vs-button
              [label]="label"
              size="xs"
              [severity]="heldOnly() ? 'warn' : 'secondary'"
              tooltip="Show only pending clips currently held back by the active sync scope"
              (clicked)="toggleHeldOnly.emit()"
            />
          }

          <div class="flex items-center gap-1.5 ml-auto">
            <label for="queue-sort" class="text-[11px] text-[var(--vs-muted)] shrink-0">Sort</label>
            <select
              id="queue-sort"
              [ngModel]="sortMode()"
              (ngModelChange)="sortChange.emit($event)"
              class="vs-select"
              vsTooltip="Change queue item ordering"
            >
              <option value="order">Download order</option>
              <option value="newest">Newest first</option>
              <option value="largest">Largest first</option>
            </select>
          </div>
        </div>

        <ng-content />
      </div>
    </div>
  `,
})
export class QueueToolbarComponent {
  readonly summary = input<QueueSummaryDto | null>(null);
  readonly activeTab = input.required<QueueStateFilter>();
  readonly search = input('');
  readonly vehicles = input<readonly CameraVehicleDto[]>([]);
  readonly selectedVehicleId = input<number | null>(null);
  readonly showDriving = input(true);
  readonly showParking = input(true);
  readonly showRo = input(true);
  readonly heldOnly = input(false);
  readonly sortMode = input<QueueSortMode>('order');

  readonly selectTab = output<QueueStateFilter>();
  readonly searchChange = output<string>();
  readonly clearSearch = output<void>();
  readonly selectVehicle = output<number | string | null>();
  readonly toggleKind = output<'driving' | 'parking' | 'ro'>();
  readonly toggleHeldOnly = output<void>();
  readonly sortChange = output<QueueSortMode>();

  readonly heldLabel = computed(() => {
    const tab = this.activeTab();
    const held = this.summary()?.held ?? 0;
    if (held <= 0 || (tab !== 'actionable' && tab !== 'pending')) return null;
    return `Held only (${held})`;
  });

  readonly tabViewModels = computed(() => {
    const s = this.summary();
    const active = this.activeTab();
    const failed = s?.failed ?? 0;
    return QUEUE_TABS.map((tab) => {
      const isActive = active === tab.id;
      const btnClass = isActive
        ? 'border-[var(--vs-accent)] bg-[var(--vs-accent)]/15 text-[var(--vs-accent)]'
        : 'border-[var(--vs-border)] bg-[var(--vs-surface)] text-[var(--vs-muted)] hover:text-[var(--vs-fg)] hover:bg-[var(--vs-surface-alt)]';
      const badgeClass =
        tab.id === 'failed' && failed > 0
          ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
          : isActive
            ? 'bg-[var(--vs-accent)]/25 text-[var(--vs-accent)]'
            : 'bg-[var(--vs-surface-alt)] text-[var(--vs-muted)]';
      return {
        id: tab.id,
        label: tab.label,
        count: countForTab(s, tab.id),
        active: isActive,
        btnClass,
        badgeClass,
      };
    });
  });
}
