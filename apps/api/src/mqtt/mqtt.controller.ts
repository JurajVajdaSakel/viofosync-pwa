import { BadRequestException, Body, Controller, Get, Inject, Post, UseGuards } from '@nestjs/common';
import { CsrfGuard, SessionGuard } from '../auth/auth.guards.js';
import { MqttService } from './mqtt.service.js';

@Controller('api/mqtt')
@UseGuards(SessionGuard)
export class MqttController {
  constructor(@Inject(MqttService) private readonly mqtt: MqttService) {}

  @Get('status')
  getStatus() {
    return this.mqtt.getStatus();
  }

  @Post('test')
  @UseGuards(CsrfGuard)
  test(
    @Body()
    body: {
      host?: string;
      port?: number;
      username?: string;
      password?: string;
      tls?: boolean;
      client_id?: string;
    },
  ) {
    if (!body?.host?.trim()) {
      throw new BadRequestException('host is required');
    }
    return this.mqtt.testConnection({
      host: body.host.trim(),
      port: body.port,
      username: body.username,
      password: body.password,
      tls: body.tls,
      client_id: body.client_id,
    });
  }
}
