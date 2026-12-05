import { Controller, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { RoleType } from '../../common/enums/role.enum';
import { SignalEngineService } from './signal-engine.service';

@Controller('admin/signals/engine')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(RoleType.ADMIN)
export class AdminSignalEngineController {
  constructor(private readonly engine: SignalEngineService) {}

  // Runs the tracker + publisher now. `?dryRun=1` only reports what would be published.
  @Post('run')
  run(@Query('dryRun') dryRun?: string) {
    return this.engine.run(dryRun === '1' || dryRun === 'true');
  }
}
