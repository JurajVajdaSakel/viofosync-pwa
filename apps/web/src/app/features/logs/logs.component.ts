import { ScrollingModule } from '@angular/cdk/scrolling';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import type { LogEntryDto, LogsResponseDto } from '@viofosync/shared';
import { formatTime } from '../../core/format';
import { WsProgressService } from '../../core/ws-progress.service';
import { VsButtonComponent, VsTagComponent, VsTooltipDirective } from '../../shared/ui';

@Component({
  selector: 'vs-logs',
  imports: [ScrollingModule, FormsModule, VsButtonComponent, VsTagComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-7xl mx-auto flex flex-col gap-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-semibold">Application Logs</h1>
          <p class="text-xs text-[var(--vs-muted)]">Virtualized SQLite ring buffer with live WebSocket tail</p>
        </div>
        <vs-button label="Refresh" icon="refresh" size="sm" tooltip="Reload logs from SQLite" (clicked)="load()" />
      </div>

      <div class="vs-card p-3 flex flex-wrap items-center gap-2">
        <select
          [ngModel]="level()"
          (ngModelChange)="level.set($event); load()"
          class="vs-select w-36"
          vsTooltip="Minimum log severity to show"
          aria-label="Log level"
        >
          @for (l of levels; track l.value) {
            <option [value]="l.value">{{ l.label }}</option>
          }
        </select>
        <input type="text" [ngModel]="loggerFilter()" (ngModelChange)="loggerFilter.set($event)" placeholder="Logger filter..." class="vs-input w-44" vsTooltip="Filter by subsystem logger name" />
        <input type="text" [ngModel]="search()" (ngModelChange)="search.set($event)" placeholder="Search messages..." class="vs-input flex-1 min-w-44" (keyup.enter)="load()" />
        <vs-button label="Apply" size="sm" severity="secondary" tooltip="Apply log filters" (clicked)="load()" />
      </div>

      <div class="vs-card overflow-hidden">
        @if (combinedEntries().length === 0) {
          <div class="p-8 text-center text-sm text-[var(--vs-muted)]">No log entries matching the selected level/filter.</div>
        } @else {
          <cdk-virtual-scroll-viewport [itemSize]="62" class="h-[560px] w-full">
            <div
              *cdkVirtualFor="let e of combinedEntries(); trackBy: trackById"
              class="h-[62px] px-3 border-b border-[var(--vs-border)] flex flex-col justify-center gap-0.5 text-xs"
            >
              <div class="flex items-center gap-2">
                <vs-tag [severity]="severity(e.level)" [value]="e.level" />
                <span class="font-mono text-[var(--vs-muted)]">{{ e.logger }}</span>
                <span class="text-[var(--vs-muted)] ml-auto">{{ formatTime(e.ts) }}</span>
              </div>
              <div class="truncate font-mono" [vsTooltip]="e.exc_text || e.message">{{ e.message }}</div>
            </div>
          </cdk-virtual-scroll-viewport>
        }
      </div>
    </div>
  `,
})
export class LogsComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly ws = inject(WsProgressService);

  readonly level = signal('WARNING');
  readonly loggerFilter = signal('');
  readonly search = signal('');
  readonly entries = signal<LogEntryDto[]>([]);
  readonly formatTime = formatTime;

  readonly levels = [
    { label: 'DEBUG', value: 'DEBUG' },
    { label: 'INFO', value: 'INFO' },
    { label: 'WARNING+', value: 'WARNING' },
    { label: 'ERROR+', value: 'ERROR' },
  ];

  readonly combinedEntries = computed(() => {
    const seen = new Set<number>();
    const minNo =
      this.level() === 'DEBUG' ? 10 : this.level() === 'INFO' ? 20 : this.level() === 'ERROR' ? 40 : 30;
    const loggerNeedle = this.loggerFilter().trim().toLowerCase();
    const searchNeedle = this.search().trim().toLowerCase();
    const out: LogEntryDto[] = [];
    for (const e of [...this.ws.liveLogs(), ...this.entries()]) {
      if (seen.has(e.id) || e.levelno < minNo) continue;
      if (loggerNeedle && !e.logger.toLowerCase().includes(loggerNeedle)) continue;
      if (searchNeedle && !`${e.message} ${e.exc_text ?? ''}`.toLowerCase().includes(searchNeedle)) continue;
      seen.add(e.id);
      out.push(e);
    }
    return out;
  });

  async ngOnInit(): Promise<void> {
    await this.load();
  }

  trackById = (_i: number, e: LogEntryDto) => e.id;

  severity(level: string): 'danger' | 'warn' | 'info' | 'secondary' {
    if (level === 'ERROR' || level === 'CRITICAL') return 'danger';
    if (level === 'WARNING') return 'warn';
    if (level === 'INFO') return 'info';
    return 'secondary';
  }

  async load(): Promise<void> {
    const params: Record<string, string> = { level: this.level(), limit: '500' };
    if (this.loggerFilter().trim()) params['logger'] = this.loggerFilter().trim();
    if (this.search().trim()) params['q'] = this.search().trim();
    try {
      const res = await firstValueFrom(this.http.get<LogsResponseDto>('/api/logs', { params }));
      this.entries.set(res.entries);
    } catch {
      // Non-fatal
    }
  }
}
