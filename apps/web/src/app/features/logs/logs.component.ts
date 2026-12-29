import { ScrollingModule } from '@angular/cdk/scrolling';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { TagModule } from 'primeng/tag';
import type { LogEntryDto, LogsResponseDto } from '@viofosync/shared';
import { formatTime } from '../../core/format';
import { WsProgressService } from '../../core/ws-progress.service';

@Component({
  selector: 'vs-logs',
  imports: [ScrollingModule, FormsModule, ButtonModule, InputTextModule, SelectModule, TagModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="max-w-7xl mx-auto flex flex-col gap-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 class="text-xl font-semibold">Application Logs</h1>
          <p class="text-xs text-[var(--vs-muted)]">Virtualized SQLite ring buffer with live WebSocket tail</p>
        </div>
        <p-button label="Refresh" icon="pi pi-refresh" size="small" (onClick)="load()" />
      </div>

      <div class="vs-card p-3 flex flex-wrap items-center gap-2">
        <p-select
          [ngModel]="level()"
          (ngModelChange)="level.set($event); load()"
          [options]="levels"
          optionLabel="label"
          optionValue="value"
          class="w-36"
        />
        <input pInputText [ngModel]="loggerFilter()" (ngModelChange)="loggerFilter.set($event)" placeholder="Logger filter..." class="w-44" />
        <input pInputText [ngModel]="search()" (ngModelChange)="search.set($event)" placeholder="Search messages..." class="flex-1 min-w-44" />
        <p-button label="Apply" size="small" severity="secondary" (onClick)="load()" />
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
                <p-tag [severity]="severity(e.level)" [value]="e.level" />
                <span class="font-mono text-[var(--vs-muted)]">{{ e.logger }}</span>
                <span class="text-[var(--vs-muted)] ml-auto">{{ formatTime(e.ts) }}</span>
              </div>
              <div class="truncate font-mono" [title]="e.exc_text || e.message">{{ e.message }}</div>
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
    const out: LogEntryDto[] = [];
    for (const e of [...this.ws.liveLogs(), ...this.entries()]) {
      if (seen.has(e.id) || e.levelno < minNo) continue;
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
