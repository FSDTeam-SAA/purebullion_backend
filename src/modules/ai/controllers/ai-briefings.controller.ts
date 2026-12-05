import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { RoleType } from '../../../common/enums/role.enum';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import type { UserDocument } from '../../auth/schemas/user.schema';
import {
  ApproveBriefingDto,
  GenerateBriefingDto,
  GetBriefingsQueryDto,
  RejectBriefingDto,
  UpdateBriefingDto,
} from '../dto/ai.dto';
import { PbAiExceptionFilter } from '../filters/pb-ai-exception.filter';
import { AiBriefingsService } from '../services/ai-briefings.service';

@Controller('admin/ai/briefings')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(RoleType.ADMIN)
@UseFilters(PbAiExceptionFilter)
export class AiBriefingsController {
  constructor(private readonly briefingsService: AiBriefingsService) {}

  @Post('generate')
  generate(
    @Body() dto: GenerateBriefingDto,
    @CurrentUser() user: UserDocument,
  ) {
    return this.briefingsService.generate(dto, user._id);
  }

  @Get()
  list(@Query() query: GetBriefingsQueryDto) {
    return this.briefingsService.list(query);
  }

  @Get(':id')
  getById(@Param('id') id: string) {
    return this.briefingsService.getById(id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateBriefingDto) {
    return this.briefingsService.update(id, dto);
  }

  @Post(':id/approve')
  approve(
    @Param('id') id: string,
    @CurrentUser() user: UserDocument,
    @Body() dto: ApproveBriefingDto,
  ) {
    return this.briefingsService.approve(id, user._id, dto);
  }

  @Post(':id/publish')
  publish(@Param('id') id: string) {
    return this.briefingsService.publish(id);
  }

  @Post(':id/reject')
  reject(@Param('id') id: string, @Body() dto: RejectBriefingDto) {
    return this.briefingsService.reject(id, dto);
  }
}
