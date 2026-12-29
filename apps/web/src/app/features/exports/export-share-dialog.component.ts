import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, input, model, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import type { CreatedShareLinkDto, ShareLinkDto } from '@viofosync/shared';
import { shareLinkOrCopy } from '../../core/pwa-media';
import { VsButtonComponent, VsDialogComponent, VsTooltipDirective } from '../../shared/ui';

const TTL_OPTIONS = [
  { label: '24 hours', value: 24 },
  { label: '72 hours', value: 72 },
  { label: '7 days', value: 168 },
  { label: '30 days', value: 720 },
];

@Component({
  selector: 'vs-export-share-dialog',
  imports: [FormsModule, VsButtonComponent, VsDialogComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <vs-dialog header="Share Export Link" [(visible)]="visible" maxWidth="28rem">
      <div class="flex flex-col gap-3 text-xs">
        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-1">
            Expires in
            <select [(ngModel)]="ttlHours" class="vs-select" vsTooltip="How long the public share link stays active">
              @for (opt of ttlOptions; track opt.value) {
                <option [ngValue]="opt.value">{{ opt.label }}</option>
              }
            </select>
          </label>
          <label class="flex flex-col gap-1">
            Max downloads
            <input type="number" [(ngModel)]="maxDownloads" min="1" max="1000" placeholder="Unlimited" class="vs-input" vsTooltip="Optional cap on attachment downloads" />
          </label>
        </div>
        <vs-button label="Create Expiring Link" icon="link" size="sm" tooltip="Generate a new signed read-only share URL" (clicked)="create()" />

        @if (created(); as c) {
          <div class="vs-surface-alt rounded p-2.5 flex flex-col gap-2">
            <div class="font-mono break-all text-[11px]">{{ fullUrl(c.url) }}</div>
            <div class="flex gap-2">
              <vs-button label="Copy / Share" icon="share" size="sm" tooltip="Copy link to clipboard or open system share sheet" (clicked)="shareCreated(c)" />
            </div>
          </div>
        }

        @if (shares().length > 0) {
          <div class="flex flex-col gap-1.5 border-t border-[var(--vs-border)] pt-2">
            <div class="font-semibold text-[var(--vs-muted)] uppercase">Active Links</div>
            @for (s of shares(); track s.id) {
              <div class="flex items-center justify-between vs-surface-alt rounded px-2 py-1.5">
                <span>
                  {{ s.expired ? 'Expired' : 'Active' }} · {{ s.downloads }}{{ s.max_downloads ? '/' + s.max_downloads : '' }} dl
                </span>
                <vs-button icon="trash" size="xs" severity="danger" tooltip="Revoke this share link immediately" ariaLabel="Revoke share" (clicked)="revoke(s.id)" />
              </div>
            }
          </div>
        }
      </div>
    </vs-dialog>
  `,
})
export class ExportShareDialogComponent {
  private readonly http = inject(HttpClient);
  readonly jobId = input.required<number>();
  readonly jobTitle = input('Shared export');
  readonly visible = model(false);

  readonly ttlOptions = TTL_OPTIONS;
  readonly shares = signal<ShareLinkDto[]>([]);
  readonly created = signal<CreatedShareLinkDto | null>(null);
  ttlHours = 72;
  maxDownloads: number | null = null;

  constructor() {
    effect(() => {
      if (this.visible()) void this.loadShares();
    });
  }

  fullUrl(rel: string): string {
    return typeof window !== 'undefined' ? `${window.location.origin}${rel}` : rel;
  }

  async loadShares(): Promise<void> {
    const res = await firstValueFrom(this.http.get<{ shares: ShareLinkDto[] }>(`/api/exports/${this.jobId()}/shares`));
    this.shares.set(res.shares);
  }

  async create(): Promise<void> {
    const res = await firstValueFrom(
      this.http.post<CreatedShareLinkDto>(`/api/exports/${this.jobId()}/share`, {
        ttl_hours: this.ttlHours,
        max_downloads: this.maxDownloads,
      }),
    );
    this.created.set(res);
    await this.loadShares();
  }

  async revoke(id: number): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/shares/${id}`));
    await this.loadShares();
  }

  async shareCreated(c: CreatedShareLinkDto): Promise<void> {
    await shareLinkOrCopy(this.jobTitle(), this.fullUrl(c.url));
  }
}
