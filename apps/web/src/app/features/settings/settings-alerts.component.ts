import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, inject, model, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { VsButtonComponent, VsTooltipDirective } from '../../shared/ui';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buf = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

@Component({
  selector: 'vs-settings-alerts',
  imports: [FormsModule, VsButtonComponent, VsTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="border-t border-[var(--vs-border)] pt-3 mt-1 flex flex-col gap-2">
      <h3 class="text-sm font-semibold">Webhooks &amp; Web Push Alerts</h3>
      <input
        type="url"
        [ngModel]="webhookUrl()"
        (ngModelChange)="webhookUrl.set($event)"
        placeholder="Discord / Pushover / ntfy webhook URL"
        vsTooltip="Outgoing webhook URL notified on RO clips, braking anomalies, exports, and low disk"
        class="vs-input w-full"
      />
      <div class="flex flex-wrap items-center gap-2">
        @if (pushSupported()) {
          <vs-button
            [label]="pushActive() ? 'Disable Push' : 'Enable Browser Push'"
            [icon]="pushActive() ? 'bell-off' : 'bell'"
            size="sm"
            [severity]="pushActive() ? 'warn' : 'secondary'"
            tooltip="Subscribe or unsubscribe this browser for native Web Push alerts"
            (clicked)="togglePush()"
          />
        }
        <vs-button
          label="Test Alert"
          icon="send"
          size="sm"
          severity="secondary"
          tooltip="Send a test alert to your webhook and subscribed browsers"
          (clicked)="testNotify()"
        />
        @if (notifyMsg()) {
          <span class="text-xs text-[var(--vs-muted)]">{{ notifyMsg() }}</span>
        }
      </div>
    </div>
  `,
})
export class SettingsAlertsComponent implements OnInit {
  private readonly http = inject(HttpClient);
  readonly webhookUrl = model<string>('');
  readonly pushSupported = signal(false);
  readonly pushActive = signal(false);
  readonly notifyMsg = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    const supported =
      typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;
    this.pushSupported.set(supported);
    if (!supported) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      this.pushActive.set(Boolean(sub));
    } catch {
      this.pushActive.set(false);
    }
  }

  async togglePush(): Promise<void> {
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        const endpoint = existing.endpoint;
        await existing.unsubscribe();
        await firstValueFrom(this.http.post('/api/notify/push/unsubscribe', { endpoint }));
        this.pushActive.set(false);
        this.notifyMsg.set('Browser push disabled.');
        return;
      }
      const { public_key } = await firstValueFrom(
        this.http.get<{ public_key: string }>('/api/notify/vapid-public-key'),
      );
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(public_key),
      });
      await firstValueFrom(this.http.post('/api/notify/push/subscribe', sub.toJSON()));
      this.pushActive.set(true);
      this.notifyMsg.set('Browser push enabled.');
    } catch {
      this.notifyMsg.set('Push subscription failed (requires HTTPS or localhost & SW).');
    }
  }

  async testNotify(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.http.post<{ ok: boolean; webhook_sent: boolean; push_sent: number }>('/api/notify/test', {}),
      );
      this.notifyMsg.set(`Webhook: ${res.webhook_sent ? 'sent' : 'skipped'} · Push: ${res.push_sent} sent`);
    } catch {
      this.notifyMsg.set('Alert test failed');
    }
  }
}
