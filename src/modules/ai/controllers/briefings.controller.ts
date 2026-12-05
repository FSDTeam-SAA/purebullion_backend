import { Controller, Get, Query, UseFilters, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { GetPublishedBriefingsQueryDto } from '../dto/ai.dto';
import { PbAiExceptionFilter } from '../filters/pb-ai-exception.filter';
import { AiBriefingsService } from '../services/ai-briefings.service';

@Controller('briefings')
@UseGuards(JwtAuthGuard)
@UseFilters(PbAiExceptionFilter)
export class BriefingsController {
  constructor(private readonly briefingsService: AiBriefingsService) {}

  @Get()
  listPublished(@Query() query: GetPublishedBriefingsQueryDto) {
    return this.briefingsService.listPublished(query);
  }
}
