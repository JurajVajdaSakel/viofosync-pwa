import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type {
  ArchiveDayCardDto,
  ArchiveDayDetailDto,
  EditorProjectDto,
  SaveEditorProjectInput,
} from '@viofosync/shared';

@Injectable({ providedIn: 'root' })
export class EditorApiService {
  private readonly http = inject(HttpClient);

  async listDays(): Promise<string[]> {
    const res = await firstValueFrom(this.http.get<{ days: ArchiveDayCardDto[] }>('/api/archive/days'));
    return res.days.map((d) => d.day);
  }

  loadDay(day: string): Promise<ArchiveDayDetailDto> {
    return firstValueFrom(this.http.get<ArchiveDayDetailDto>(`/api/archive/day/${encodeURIComponent(day)}`));
  }

  async listProjects(date?: string): Promise<EditorProjectDto[]> {
    const params: Record<string, string> = date ? { date } : {};
    const res = await firstValueFrom(this.http.get<{ projects: EditorProjectDto[] }>('/api/editor/projects', { params }));
    return res.projects;
  }

  getProject(id: number): Promise<EditorProjectDto> {
    return firstValueFrom(this.http.get<EditorProjectDto>(`/api/editor/projects/${id}`));
  }

  createProject(payload: SaveEditorProjectInput): Promise<EditorProjectDto> {
    return firstValueFrom(this.http.post<EditorProjectDto>('/api/editor/projects', payload));
  }

  updateProject(id: number, payload: SaveEditorProjectInput): Promise<EditorProjectDto> {
    return firstValueFrom(this.http.put<EditorProjectDto>(`/api/editor/projects/${id}`, payload));
  }

  saveProject(id: number | null, payload: SaveEditorProjectInput): Promise<EditorProjectDto> {
    return id ? this.updateProject(id, payload) : this.createProject(payload);
  }

  deleteProject(id: number): Promise<{ deleted: boolean }> {
    return firstValueFrom(this.http.delete<{ deleted: boolean }>(`/api/editor/projects/${id}`));
  }
}
