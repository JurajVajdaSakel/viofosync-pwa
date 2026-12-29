import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { EditorService } from './editor.service.js';

function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('invalid project id');
  return id;
}

@Controller('api/editor/projects')
@UseGuards(SessionGuard)
export class EditorController {
  constructor(@Inject(EditorService) private readonly editor: EditorService) {}

  @Get()
  list(
    @Query('date') date?: string,
    @Query('camera_id') cameraId?: string,
    @Query('limit') limit?: string,
  ) {
    return {
      projects: this.editor.listProjects({
        date: date || undefined,
        cameraId: cameraId ? Number(cameraId) : undefined,
        limit: limit ? Number(limit) : undefined,
      }),
    };
  }

  @Get(':id')
  getOne(@Param('id') idStr: string) {
    return this.editor.getProject(parseId(idStr));
  }

  @Post()
  @UseGuards(CsrfGuard)
  create(@Body() body: unknown) {
    return this.editor.createProject(body);
  }

  @Put(':id')
  @UseGuards(CsrfGuard)
  update(@Param('id') idStr: string, @Body() body: unknown) {
    return this.editor.updateProject(parseId(idStr), body);
  }

  @Delete(':id')
  @UseGuards(CsrfGuard)
  remove(@Param('id') idStr: string) {
    return this.editor.deleteProject(parseId(idStr));
  }
}
