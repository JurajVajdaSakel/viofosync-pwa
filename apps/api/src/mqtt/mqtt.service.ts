import mqtt, { type MqttClient } from 'mqtt';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { MASKED_SECRET, type MqttStatusDto, type SyncStatusPayload } from '@viofosync/shared';
import { SettingsService, type SettingsSnapshot } from '../config/settings.service.js';
import { HubService } from '../hub/hub.service.js';
import { StorageService } from '../storage/storage.service.js';

@Injectable()
export class MqttService implements OnModuleInit, OnModuleDestroy {
  private client: MqttClient | null = null;
  private status: MqttStatusDto = { state: 'idle', detail: null, last_published_at: null };
  private publishTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private unsubStatus: (() => void) | null = null;
  private lastPublishedKey = '';

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(HubService) private readonly hub: HubService,
    @Inject(StorageService) private readonly storage: StorageService,
  ) {}

  onModuleInit(): void {
    this.unsubStatus = this.hub.onStatusChange((st) => this.onHubStatusChanged(st));
    if (process.env.VIOFOSYNC_DISABLE_WORKERS === '1') return;
    this.reconnect();
    this.settings.subscribe((keys) => {
      if ([...keys].some((k) => k.startsWith('MQTT_'))) {
        this.reconnect();
      }
    });
  }

  onModuleDestroy(): void {
    if (this.unsubStatus) {
      this.unsubStatus();
      this.unsubStatus = null;
    }
    this.disconnect();
  }

  getStatus(): MqttStatusDto {
    return this.status;
  }

  availabilityTopic(snap: SettingsSnapshot = this.settings.get()): string {
    return `${snap.MQTT_DISCOVERY_PREFIX}/sensor/${snap.MQTT_NODE_ID}/availability`;
  }

  stateTopic(snap: SettingsSnapshot = this.settings.get()): string {
    return `${snap.MQTT_DISCOVERY_PREFIX}/sensor/${snap.MQTT_NODE_ID}/state`;
  }

  syncButtonCommandTopic(snap: SettingsSnapshot = this.settings.get()): string {
    return `${snap.MQTT_DISCOVERY_PREFIX}/button/${snap.MQTT_NODE_ID}_sync_now/set`;
  }

  buildDiscoveryPayloads(snap: SettingsSnapshot = this.settings.get()): Array<{ topic: string; payload: Record<string, unknown> }> {
    const node = snap.MQTT_NODE_ID;
    const prefix = snap.MQTT_DISCOVERY_PREFIX;
    const stateTopic = this.stateTopic(snap);
    const availTopic = this.availabilityTopic(snap);
    const device = {
      identifiers: [`viofosync_${node}`],
      name: snap.INSTANCE_NAME || 'ViofoSync',
      manufacturer: 'ViofoSync',
      model: 'v3',
    };
    const availabilityFields = {
      availability_topic: availTopic,
      payload_available: 'online',
      payload_not_available: 'offline',
    };
    const sensors: Array<{ key: string; name: string; template: string; unit?: string; deviceClass?: string }> = [
      { key: 'pending', name: 'Pending Clips', template: '{{ value_json.pending_count }}' },
      { key: 'pending_bytes', name: 'Pending Bytes', template: '{{ value_json.pending_bytes }}', unit: 'B', deviceClass: 'data_size' },
      { key: 'storage_pct', name: 'Storage Used', template: '{{ value_json.storage_pct }}', unit: '%' },
      { key: 'dashcam_online', name: 'Dashcam Online', template: '{{ value_json.dashcam_online }}' },
      { key: 'sync_state', name: 'Sync State', template: '{{ value_json.state }}' },
      { key: 'battery_voltage', name: 'Battery Voltage', template: '{{ value_json.camera_voltage_v }}', unit: 'V', deviceClass: 'voltage' },
      { key: 'acc_connected', name: 'Hardwire ACC Connected', template: '{{ value_json.camera_acc_connected }}' },
      { key: 'ssd_free_bytes', name: 'SSD Free Space', template: '{{ value_json.camera_ssd_free_bytes }}', unit: 'B', deviceClass: 'data_size' },
    ];
    const items: Array<{ topic: string; payload: Record<string, unknown> }> = sensors.map((s) => ({
      topic: `${prefix}/sensor/${node}_${s.key}/config`,
      payload: {
        name: s.name,
        unique_id: `${node}_${s.key}`,
        state_topic: stateTopic,
        value_template: s.template,
        ...(s.unit ? { unit_of_measurement: s.unit } : {}),
        ...(s.deviceClass ? { device_class: s.deviceClass } : {}),
        ...availabilityFields,
        device,
      },
    }));
    items.push({
      topic: `${prefix}/button/${node}_sync_now/config`,
      payload: {
        name: 'Sync Now',
        unique_id: `${node}_sync_now`,
        command_topic: this.syncButtonCommandTopic(snap),
        icon: 'mdi:sync',
        ...availabilityFields,
        device,
      },
    });
    return items;
  }

  handleCommandMessage(topic: string): boolean {
    if (topic !== this.syncButtonCommandTopic(this.settings.get())) return false;
    this.hub.requestSyncTrigger();
    this.scheduleDebouncedPublish(50);
    return true;
  }

  private onHubStatusChanged(st: SyncStatusPayload): void {
    const key = `${st.dashcam_online}|${st.state}|${st.pending_count}|${st.last_cycle_at}|${st.camera_voltage_v ?? ''}|${st.camera_acc_connected ?? ''}|${st.camera_ssd_free_bytes ?? ''}`;
    if (key === this.lastPublishedKey) return;
    this.lastPublishedKey = key;
    if (this.client?.connected) {
      this.scheduleDebouncedPublish(500);
    }
  }

  private scheduleDebouncedPublish(delayMs: number): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.publishState();
    }, delayMs);
    this.debounceTimer.unref();
  }

  private disconnect(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.publishTimer) {
      clearInterval(this.publishTimer);
      this.publishTimer = null;
    }
    if (this.client) {
      const c = this.client;
      this.client = null;
      const snap = this.settings.get();
      try {
        if (c.connected) {
          c.publish(this.availabilityTopic(snap), 'offline', { retain: true, qos: snap.MQTT_QOS });
          c.end(false);
        } else {
          c.end(true);
        }
      } catch {
        // Ignore
      }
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
    const availTopic = this.availabilityTopic(snap);
    const client = mqtt.connect(url, {
      username: snap.MQTT_USERNAME || undefined,
      password: snap.MQTT_PASSWORD || undefined,
      clientId: snap.MQTT_CLIENT_ID || `viofosync_${snap.MQTT_NODE_ID}`,
      reconnectPeriod: 15_000,
      will: {
        topic: availTopic,
        payload: Buffer.from('offline'),
        qos: snap.MQTT_QOS,
        retain: true,
      },
    });
    this.client = client;
    client.on('connect', () => {
      const cur = this.settings.get();
      this.status = { state: 'connected', detail: null, last_published_at: this.status.last_published_at };
      client.publish(this.availabilityTopic(cur), 'online', { retain: true, qos: cur.MQTT_QOS });
      client.subscribe(this.syncButtonCommandTopic(cur), { qos: cur.MQTT_QOS });
      this.publishDiscovery();
      this.publishState();
      if (this.publishTimer) clearInterval(this.publishTimer);
      this.publishTimer = setInterval(() => this.publishState(), 30_000);
      this.publishTimer.unref();
    });
    client.on('message', (topic) => {
      this.handleCommandMessage(topic);
    });
    client.on('error', (err) => {
      this.status = { state: 'error', detail: err.message, last_published_at: this.status.last_published_at };
    });
  }

  private publishDiscovery(): void {
    const snap = this.settings.get();
    if (!this.client || !snap.MQTT_DISCOVERY_ENABLED) return;
    for (const item of this.buildDiscoveryPayloads(snap)) {
      this.client.publish(item.topic, JSON.stringify(item.payload), { retain: true, qos: snap.MQTT_QOS });
    }
  }

  private publishState(): void {
    const snap = this.settings.get();
    if (!this.client?.connected) return;
    const usage = this.storage.getUsage();
    this.client.publish(
      this.stateTopic(snap),
      JSON.stringify({
        pending_count: this.hub.lastState.pending_count,
        pending_bytes: this.hub.lastState.pending_bytes,
        dashcam_online: Boolean(this.hub.lastState.dashcam_online),
        storage_pct: usage.used_pct,
        state: this.hub.lastState.state,
        camera_voltage_v: this.hub.lastState.camera_voltage_v ?? null,
        camera_acc_connected: this.hub.lastState.camera_acc_connected ?? null,
        camera_ssd_free_bytes: this.hub.lastState.camera_ssd_free_bytes ?? null,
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
