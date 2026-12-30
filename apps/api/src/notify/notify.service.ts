import { request as undiciRequest } from 'undici';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import { LogsService } from '../logs/logs.service.js';
import {
  generateVapidKeys,
  sendWebPushNotification,
  type PushSubscriptionRecord,
  type VapidKeyPair,
} from './vapid-push.js';
import { formatWebhookRequest } from './webhook-formatter.js';

export type NotifyEventKind = 'ro_synced' | 'anomaly_detected' | 'export_done' | 'disk_critical' | 'low_voltage' | 'test';

const VAPID_KV_KEY = 'vapid_keys';

@Injectable()
export class NotifyService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(LogsService) private readonly logs: LogsService,
  ) {}

  getVapidKeys(): VapidKeyPair {
    const row = this.db.sqlite.prepare('SELECT value FROM kv WHERE key = ?').get(VAPID_KV_KEY) as { value: string } | undefined;
    if (row?.value) {
      try {
        return JSON.parse(row.value) as VapidKeyPair;
      } catch {
        // Regenerate if corrupt
      }
    }
    const keys = generateVapidKeys();
    this.db.sqlite
      .prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)')
      .run(VAPID_KV_KEY, JSON.stringify(keys));
    return keys;
  }

  subscribePush(sub: { endpoint: string; keys?: { p256dh?: string; auth?: string }; user_agent?: string }): void {
    const endpoint = sub.endpoint?.trim() ?? '';
    const p256dh = sub.keys?.p256dh?.trim() ?? '';
    const auth = sub.keys?.auth?.trim() ?? '';
    let validUrl = false;
    try {
      const parsed = new URL(endpoint);
      validUrl = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      validUrl = false;
    }
    const p256dhOk = p256dh.length > 0 && Buffer.from(p256dh, 'base64url').length >= 16;
    const authOk = auth.length > 0 && Buffer.from(auth, 'base64url').length >= 16;
    if (!validUrl || !p256dhOk || !authOk) {
      throw new BadRequestException('valid http(s) push endpoint and keys are required');
    }
    this.db.sqlite
      .prepare(
        `INSERT OR REPLACE INTO push_subscriptions (endpoint, p256dh, auth, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(endpoint, p256dh, auth, sub.user_agent ?? null, Math.floor(Date.now() / 1000));
  }

  unsubscribePush(endpoint: string): { deleted: boolean } {
    const res = this.db.sqlite.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
    return { deleted: res.changes > 0 };
  }

  private async dispatchWebhook(event: NotifyEventKind, title: string, message: string): Promise<boolean> {
    const snap = this.settings.get();
    if (!snap.WEBHOOK_URL) return false;
    if (event !== 'test' && snap.WEBHOOK_EVENTS.length > 0 && !snap.WEBHOOK_EVENTS.includes(event)) {
      return false;
    }
    const req = formatWebhookRequest(snap.WEBHOOK_URL, {
      event,
      title,
      message,
      instance: snap.INSTANCE_NAME,
      timestamp: Math.floor(Date.now() / 1000),
    });
    if (!req) return false;
    try {
      const res = await undiciRequest(req.url, {
        method: 'POST',
        headers: req.headers,
        body: req.body,
        headersTimeout: 8_000,
        bodyTimeout: 8_000,
      });
      await res.body.dump();
      return res.statusCode >= 200 && res.statusCode < 300;
    } catch (err) {
      this.logs.warn('notify', `webhook failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  private async dispatchWebPush(title: string, message: string, event: NotifyEventKind): Promise<number> {
    const subs = this.db.sqlite
      .prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions')
      .all() as PushSubscriptionRecord[];
    if (subs.length === 0) return 0;
    const keys = this.getVapidKeys();
    const payload = JSON.stringify({ title, body: message, event });
    let sent = 0;
    for (const sub of subs) {
      try {
        const res = await sendWebPushNotification(sub, payload, keys);
        if (res.ok) sent += 1;
        else if (res.gone) this.unsubscribePush(sub.endpoint);
      } catch {
        // Ignore single-endpoint failures
      }
    }
    return sent;
  }

  async notifyEvent(
    event: NotifyEventKind,
    title: string,
    message: string,
  ): Promise<{ webhook_sent: boolean; push_sent: number }> {
    const [webhook_sent, push_sent] = await Promise.all([
      this.dispatchWebhook(event, title, message),
      this.dispatchWebPush(title, message, event),
    ]);
    return { webhook_sent, push_sent };
  }
}
