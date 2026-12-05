import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SignalsService } from './signals.service';
import {
  CreateSignalDto,
  UpdateSignalDto,
  GetAdminSignalsQueryDto,
  UpdateAdminSignalStatusDto,
} from './dto/signal.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RoleType } from '../../common/enums/role.enum';
import type { UserDocument } from '../auth/schemas/user.schema';

@Controller('admin/signals')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(RoleType.ADMIN) // every admin signal endpoint requires a signed-in admin
export class AdminSignalsController {
  constructor(private readonly signalsService: SignalsService) {}

  // ─── 1. Top 3 KPI Cards (active signals, target-reached rate, average reward) ───
  @Get('stats')
  getAdminStats(): Promise<any> {
    return this.signalsService.getAdminStats();
  }

  // ─── 2. Admin Signals Table (Matching Screenshot) ──────────────────────────────────
  // Supports ?tab=all|performance|archived & ?status=active|suspended & ?search= & ?page=1 & ?limit=9
  @Get()
  getAdminSignals(
    @Query() query: GetAdminSignalsQueryDto,
  ): Promise<any> {
    return this.signalsService.getAdminSignals(query);
  }

  // ─── 3. Toggle Signal Status (Active ↔ Suspended) ───────────────────────────────────
  @Patch(':id/status')
  updateAdminSignalStatus(
    @Param('id') id: string,
    @Body() dto: UpdateAdminSignalStatusDto,
  ): Promise<any> {
    return this.signalsService.updateAdminSignalStatus(id, dto.status);
  }

  // ─── 4. Admin Create / Publish Signal ──────────────────────────────────────────────
  @Post()
  createSignal(@Body() dto: CreateSignalDto, @CurrentUser() user: UserDocument): Promise<any> {
    return this.signalsService.createSignal(dto, user?._id);
  }

  // ─── 5. Admin Update Signal ────────────────────────────────────────────────────────
  @Put(':id')
  updateSignal(
    @Param('id') id: string,
    @Body() dto: UpdateSignalDto,
  ): Promise<any> {
    return this.signalsService.updateSignal(id, dto);
  }

  // ─── 6. Admin Delete Signal ────────────────────────────────────────────────────────
  @Delete(':id')
  deleteSignal(@Param('id') id: string): Promise<any> {
    return this.signalsService.deleteSignal(id);
  }
}

