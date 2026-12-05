import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import type { UserDocument } from '../../auth/schemas/user.schema';
import { ChatMessageDto } from '../dto/ai.dto';
import { PbAiExceptionFilter } from '../filters/pb-ai-exception.filter';
import { AiChatService } from '../services/ai-chat.service';

@Controller('ai/chat')
@UseGuards(JwtAuthGuard)
@UseFilters(PbAiExceptionFilter)
export class AiChatController {
  constructor(private readonly aiChatService: AiChatService) {}

  @Post()
  @SkipThrottle()
  async chat(
    @CurrentUser() user: UserDocument,
    @Body() dto: ChatMessageDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await this.aiChatService.streamChat(user, dto, req, res);
  }

  @Get('conversations/:id')
  getConversation(@CurrentUser() user: UserDocument, @Param('id') id: string) {
    return this.aiChatService.getConversation(user, id);
  }
}
