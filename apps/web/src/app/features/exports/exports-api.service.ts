import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  ArchiveDayCardDto,
  CreateExportJobInput,
  DetectedEncodersDto,
  EditorProjectDto,
  ExportJobDto,
  ExportPresetSpecDto,
} from '@viofosync/shared';

@Injectable({ providedIn: 'root' })
export class ExportsApiService {
  private readonly http = inject(HttpClient);

  getPresets(): Promise<{ presets: ExportPresetSpecDto[]; encoders: DetectedEncodersDto }> {
    return firstValueFrom(
      this.http.get<{ presets: ExportPresetSpecDto[]; encoders: DetectedEncodersDto }>('/api/exports/presets'),
    );
  }

  async listJobs(): Promise<ExportJobDto[]> {
    const res = await firstValueFrom(this.http.get<{ jobs: ExportJobDto[] }>('/api/exports'));
    return res.jobs;
  }

  async listProjects(): Promise<EditorProjectDto[]> {
    const res = await firstValueFrom(this.http.get<{ projects: EditorProjectDto[] }>('/api/editor/projects'));
    return res.projects;
  }

  async listDays(): Promise<string[]> {
    const res = await firstValueFrom(this.http.get<{ days: ArchiveDayCardDto[] }>('/api/archive/days'));
    return res.days.map((d) => d.day);
  }

  createJob(payload: CreateExportJobInput): Promise<ExportJobDto> {
    return firstValueFrom(this.http.post<ExportJobDto>('/api/exports', payload));
  }

  pauseJob(id: number): Promise<ExportJobDto> {
    return firstValueFrom(this.http.post<ExportJobDto>(`/api/exports/${id}/pause`, {}));
  }

  resumeJob(id: number): Promise<ExportJobDto> {
    return firstValueFrom(this.http.post<ExportJobDto>(`/api/exports/${id}/resume`, {}));
  }

  cancelJob(id: number): Promise<ExportJobDto> {
    return firstValueFrom(this.http.post<ExportJobDto>(`/api/exports/${id}/cancel`, {}));
  }

  deleteJob(id: number): Promise<{ deleted: boolean }> {
    return firstValueFrom(this.http.delete<{ deleted: boolean }>(`/api/exports/${id}`));
  }
}
