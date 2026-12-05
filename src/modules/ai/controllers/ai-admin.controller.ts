import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { Roles } from '../../../common/decorators/roles.decorator';
import { RoleType } from '../../../common/enums/role.enum';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import {
  ApplySignalRationaleDto,
  IngestKnowledgeDto,
  IngestNewsDto,
} from '../dto/ai.dto';
import { PbAiExceptionFilter } from '../filters/pb-ai-exception.filter';
import { AiAdminService } from '../services/ai-admin.service';

@Controller('admin/ai')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(RoleType.ADMIN)
@UseFilters(PbAiExceptionFilter)
export class AiAdminController {
  constructor(private readonly aiAdminService: AiAdminService) {}

  @Post('signals/:signalId/rationale')
  generateSignalRationale(@Param('signalId') signalId: string) {
    return this.aiAdminService.generateSignalRationale(signalId);
  }

  @Post('signals/:signalId/rationale/apply')
  applySignalRationale(
    @Param('signalId') signalId: string,
    @Body() dto: ApplySignalRationaleDto,
  ) {
    return this.aiAdminService.applySignalRationale(signalId, dto);
  }

  @Post('knowledge/ingest')
  ingestKnowledge(@Body() dto: IngestKnowledgeDto) {
    return this.aiAdminService.ingestKnowledge(dto);
  }

  @Post('knowledge/ingest/news/:newsId')
  ingestNewsArticle(
    @Param('newsId') newsId: string,
    @Body() dto: IngestNewsDto,
  ) {
    return this.aiAdminService.ingestNewsArticle(newsId, dto?.force);
  }

  @Get('health')
  health() {
    return this.aiAdminService.health();
  }
}
