import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  SaveEditorProjectSchema,
  type EditorProjectAst,
  type EditorProjectDto,
} from '@viofosync/shared';
import { DbService } from '../db/db.service.js';

interface EditorProjectRow {
  id: number;
  camera_id: number | null;
  title: string;
  date: string | null;
  journey_idx: number | null;
  in_ts: number;
  out_ts: number;
  project_json: string;
  updated_at: number;
}

function rowToDto(row: EditorProjectRow): EditorProjectDto {
  return {
    id: row.id,
    camera_id: row.camera_id,
    title: row.title,
    date: row.date,
    journey_idx: row.journey_idx,
    in_ts: row.in_ts,
    out_ts: row.out_ts,
    project: JSON.parse(row.project_json) as EditorProjectAst,
    updated_at: row.updated_at,
  };
}

function parseProjectPayload(raw: unknown) {
  const result = SaveEditorProjectSchema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new BadRequestException(first ? `${first.path.join('.')}: ${first.message}` : 'invalid editor project');
  }
  return result.data;
}

@Injectable()
export class EditorService {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  listProjects(filters?: { date?: string; cameraId?: number; limit?: number }): EditorProjectDto[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters?.date) {
      where.push('date = ?');
      params.push(filters.date);
    }
    if (filters?.cameraId) {
      where.push('camera_id = ?');
      params.push(filters.cameraId);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(200, filters?.limit ?? 100));
    const rows = this.db.sqlite
      .prepare(`SELECT * FROM editor_projects ${whereSql} ORDER BY updated_at DESC, id DESC LIMIT ?`)
      .all(...params, limit) as EditorProjectRow[];
    return rows.map(rowToDto);
  }

  getProject(id: number): EditorProjectDto {
    const row = this.db.sqlite
      .prepare('SELECT * FROM editor_projects WHERE id = ?')
      .get(id) as EditorProjectRow | undefined;
    if (!row) throw new NotFoundException('editor project not found');
    return rowToDto(row);
  }

  createProject(raw: unknown): EditorProjectDto {
    const parsed = parseProjectPayload(raw);
    const now = Math.floor(Date.now() / 1000);
    const res = this.db.sqlite
      .prepare(
        `INSERT INTO editor_projects (camera_id, title, date, journey_idx, in_ts, out_ts, project_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.camera_id ?? null,
        parsed.title,
        parsed.date ?? null,
        parsed.journey_idx ?? null,
        parsed.in_ts,
        parsed.out_ts,
        JSON.stringify(parsed.project),
        now,
      );
    return this.getProject(Number(res.lastInsertRowid));
  }

  updateProject(id: number, raw: unknown): EditorProjectDto {
    const existing = this.getProject(id);
    const incoming = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const merged = {
      camera_id: existing.camera_id,
      title: existing.title,
      date: existing.date,
      journey_idx: existing.journey_idx,
      in_ts: existing.in_ts,
      out_ts: existing.out_ts,
      project: existing.project,
      ...incoming,
    };
    const parsed = parseProjectPayload(merged);
    const now = Math.floor(Date.now() / 1000);
    this.db.sqlite
      .prepare(
        `UPDATE editor_projects
         SET camera_id = ?, title = ?, date = ?, journey_idx = ?, in_ts = ?, out_ts = ?, project_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        parsed.camera_id ?? null,
        parsed.title,
        parsed.date ?? null,
        parsed.journey_idx ?? null,
        parsed.in_ts,
        parsed.out_ts,
        JSON.stringify(parsed.project),
        now,
        id,
      );
    return this.getProject(id);
  }

  deleteProject(id: number): { deleted: boolean } {
    const res = this.db.sqlite.prepare('DELETE FROM editor_projects WHERE id = ?').run(id);
    return { deleted: res.changes > 0 };
  }
}
