import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { CameraVehicleDto, SaveCameraVehicleInput } from '@viofosync/shared';

@Injectable({ providedIn: 'root' })
export class VehiclesStore {
  private readonly http = inject(HttpClient);
  private inflight: Promise<CameraVehicleDto[]> | null = null;

  readonly vehicles = signal<CameraVehicleDto[]>([]);
  readonly loading = signal(false);
  readonly loaded = signal(false);

  readonly activeVehicle = computed<CameraVehicleDto | null>(() => {
    const list = this.vehicles();
    return list.find((v) => v.is_default) ?? list[0] ?? null;
  });

  async load(force = false): Promise<CameraVehicleDto[]> {
    if (this.loaded() && !force) return this.vehicles();
    if (this.inflight) return this.inflight;
    this.loading.set(true);
    this.inflight = (async () => {
      try {
        const res = await firstValueFrom(this.http.get<{ cameras: CameraVehicleDto[] }>('/api/cameras'));
        this.vehicles.set(res.cameras);
        this.loaded.set(true);
        return res.cameras;
      } catch {
        return this.vehicles();
      } finally {
        this.loading.set(false);
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  refresh(): Promise<CameraVehicleDto[]> {
    return this.load(true);
  }

  async create(body: Partial<SaveCameraVehicleInput> & { name: string }): Promise<CameraVehicleDto> {
    const created = await firstValueFrom(this.http.post<CameraVehicleDto>('/api/cameras', body));
    await this.refresh();
    return created;
  }

  async update(id: number, body: Partial<SaveCameraVehicleInput>): Promise<CameraVehicleDto> {
    const updated = await firstValueFrom(this.http.put<CameraVehicleDto>(`/api/cameras/${id}`, body));
    await this.refresh();
    return updated;
  }

  async activate(id: number): Promise<CameraVehicleDto> {
    const active = await firstValueFrom(this.http.post<CameraVehicleDto>(`/api/cameras/${id}/activate`, {}));
    await this.refresh();
    return active;
  }

  async remove(id: number): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/cameras/${id}`));
    await this.refresh();
  }
}
