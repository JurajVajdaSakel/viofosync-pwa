import mqtt, { type MqttClient } from 'mqtt';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { MASKED_SECRET, type MqttStatusDto } from '@viofosync/shared';
import { SettingsService } from '../config/settings.service.js';
import { HubService } from '../hub/hub.service.js';
import { StorageService } from '../storage/storage.service.js';

@Injectable()
export class MqttService implements OnModuleInit, OnModuleDestroy {
  private client: MqttClient | null = null;
  private status: MqttStatusDto = { state: 'idle', detail: null, last_published_at: null };
  private publishTimer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(HubService) private readonly hub: HubService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  onModuleInit(): void {
    if (process.env.VIOFOSYNC_DISABLE_WORKERS === '1') return;
    this.reconnect();
    this.settings.subscribe((keys) => {
      if ([...keys].some((k) => k.startsWith('MQTT_'))) {
        this.reconnect();
      }
    });
  }

  onModuleDestroy(): void {
    this.disconnect();
  }

  getStatus(): MqttStatusDto {
    return this.status;
  }

  private disconnect(): void {
    if (this.publishTimer) {
      clearInterval(this.publishTimer);
      this.publishTimer = null;
    }
    if (this.client) {
      try {
        this.client.end(true);
      } catch {
        // Ignore
      }
      this.client = null;
    }
  }

  private reconnect(): void {
    this.disconnect();
    const snap = this.settings.get();
    if (!snap.MQTT_ENABLED || !snap.MQTT_HOST) {
      this.status = { state: 'disabled', detail: null, last_published_at: null };
      return;
    }
    const protocol = snap.MQTT_TLS ? 'mqtts' : 'mqtt';
    const url = `${protocol}://${snap.MQTT_HOST}:${snap.MQTT_PORT}`;
    this.status = { state: 'connecting', detail: url, last_published_at: null };
    const client = mqtt.connect(url, {
      username: snap.MQTT_USERNAME || undefined,
      password: snap.MQTT_PASSWORD || undefined,
      clientId: snap.MQTT_CLIENT_ID || `viofosync_${snap.MQTT_NODE_ID}`,
      reconnectPeriod: 15_000,
    });
    this.client = client;
    client.on('connect', () => {
      this.status = { state: 'connected', detail: null, last_published_at: this.status.last_published_at };
      this.publishDiscovery();
      this.publishState();
      if (this.publishTimer) clearInterval(this.publishTimer);
      this.publishTimer = setInterval(() => this.publishState(), 30_000);
      this.publishTimer.unref();
    });
    client.on('error', (err) => {
      this.status = { state: 'error', detail: err.message, last_published_at: this.status.last_published_at };
    });
  }

  private publishDiscovery(): void {
    const snap = this.settings.get();
    if (!this.client || !snap.MQTT_DISCOVERY_ENABLED) return;
    const node = snap.MQTT_NODE_ID;
    const prefix = snap.MQTT_DISCOVERY_PREFIX;
    const stateTopic = `${prefix}/sensor/${node}/state`;
    const device = {
      identifiers: [`viofosync_${node}`],
      name: snap.INSTANCE_NAME || 'ViofoSync',
      manufacturer: 'ViofoSync',
      model: 'v3',
    };
    const sensors = [
      { key: 'pending', name: 'Pending Clips', template: '{{ value_json.pending_count }}' },
      { key: 'storage_pct', name: 'Storage Used', template: '{{ value_json.storage_pct }}', unit: '%' },
      { key: 'dashcam_online', name: 'Dashcam Online', template: '{{ value_json.dashcam_online }}' },
    ];
    for (const s of sensors) {
      this.client.publish(
        `${prefix}/sensor/${node}_${s.key}/config`,
        JSON.stringify({
          name: s.name,
          unique_id: `${node}_${s.key}`,
          state_topic: stateTopic,
          value_template: s.template,
          unit_of_measurement: s.unit,
          device,
        }),
        { retain: true, qos: snap.MQTT_QOS },
      );
    }
  }

  private publishState(): void {
    const snap = this.settings.get();
    if (!this.client?.connected) return;
    const usage = this.storage.getUsage();
    const stateTopic = `${snap.MQTT_DISCOVERY_PREFIX}/sensor/${snap.MQTT_NODE_ID}/state`;
    this.client.publish(
      stateTopic,
      JSON.stringify({
        pending_count: this.hub.lastState.pending_count,
        pending_bytes: this.hub.lastState.pending_bytes,
        dashcam_online: Boolean(this.hub.lastState.dashcam_online),
        storage_pct: usage.used_pct,
        state: this.hub.lastState.state,
      }),
      { retain: true, qos: snap.MQTT_QOS },
    );
    this.status = { state: 'connected', detail: null, last_published_at: Math.floor(Date.now() / 1000) };
  }

  async testConnection(opts: {
    host: string;
    port?: number;
    username?: string;
    password?: string;
    tls?: boolean;
    client_id?: string;
  }): Promise<{ ok: boolean; detail: string }> {
    const password =
      opts.password === MASKED_SECRET ? this.settings.get().MQTT_PASSWORD : (opts.password ?? '');
    const protocol = opts.tls ? 'mqtts' : 'mqtt';
    const url = `${protocol}://${opts.host}:${opts.port ?? 1883}`;

    return new Promise((resolve) => {
      const client = mqtt.connect(url, {
        username: opts.username || undefined,
        password: password || undefined,
        clientId: opts.client_id || undefined,
        connectTimeout: 5_000,
        reconnectPeriod: 0,
      });
      let settled = false;
      const done = (res: { ok: boolean; detail: string }) => {
        if (settled) return;
        settled = true;
        client.end(true);
        resolve(res);
      };
      const timer = setTimeout(() => done({ ok: false, detail: 'connection timed out (5s)' }), 5_000);
      timer.unref();
      client.once('connect', () => {
        clearTimeout(timer);
        done({ ok: true, detail: 'connected' });
      });
      client.once('error', (err) => {
        clearTimeout(timer);
        done({ ok: false, detail: `connection failed: ${err.message}` });
      });
    });
  }
}
