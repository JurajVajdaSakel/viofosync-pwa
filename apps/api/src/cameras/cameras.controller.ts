import { BadRequestException, Body, Controller, Delete, Get, Inject, Param, Post, Put, UseGuards } from '@nestjs/common';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { CamerasService } from './cameras.service.js';

function parseVehicleId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new BadRequestException('invalid vehicle id');
  return id;
}

@Controller('api/cameras')
@UseGuards(SessionGuard)
export class CamerasController {
  constructor(@Inject(CamerasService) private readonly cameras: CamerasService) {}

  @Get()
  list() {
    return { cameras: this.cameras.list() };
  }

  @Post()
  @UseGuards(CsrfGuard)
  create(@Body() body: unknown) {
    return this.cameras.create(body);
  }

  @Put(':id')
  @UseGuards(CsrfGuard)
  update(@Param('id') idStr: string, @Body() body: unknown) {
    return this.cameras.update(parseVehicleId(idStr), body);
  }

  @Post(':id/activate')
  @UseGuards(CsrfGuard)
  activate(@Param('id') idStr: string) {
    return this.cameras.activate(parseVehicleId(idStr));
  }

  @Delete(':id')
  @UseGuards(CsrfGuard)
  remove(@Param('id') idStr: string) {
    return this.cameras.remove(parseVehicleId(idStr));
  }
}
