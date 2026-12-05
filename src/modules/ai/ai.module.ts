import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import {
  NewsArticle,
  NewsArticleSchema,
} from '../news/schemas/news-article.schema';
import { SignalsModule } from '../signals/signals.module';
import {
  SubscriptionPlan,
  SubscriptionPlanSchema,
} from '../subscription/schemas/subscription-plan.schema';
import { AiAdminController } from './controllers/ai-admin.controller';
import { AiBriefingsController } from './controllers/ai-briefings.controller';
import { AiChatController } from './controllers/ai-chat.controller';
import { BriefingsController } from './controllers/briefings.controller';
import pbAiConfig from './pb-ai.config';
import { PbAiClient } from './pb-ai.client';
import { AiBriefing, AiBriefingSchema } from './schemas/ai-briefing.schema';
import { AiAdminService } from './services/ai-admin.service';
import { AiBriefingsService } from './services/ai-briefings.service';
import { AiChatService } from './services/ai-chat.service';

@Module({
  imports: [
    ConfigModule.forFeature(pbAiConfig),
    MongooseModule.forFeature([
      { name: AiBriefing.name, schema: AiBriefingSchema },
      { name: NewsArticle.name, schema: NewsArticleSchema },
      { name: SubscriptionPlan.name, schema: SubscriptionPlanSchema },
    ]),
    AuthModule,
    SignalsModule,
  ],
  controllers: [
    AiChatController,
    AiBriefingsController,
    BriefingsController,
    AiAdminController,
  ],
  providers: [PbAiClient, AiChatService, AiBriefingsService, AiAdminService],
  exports: [PbAiClient, AiBriefingsService, AiAdminService],
})
export class AiModule {}
