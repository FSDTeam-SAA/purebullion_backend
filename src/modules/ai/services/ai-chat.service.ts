import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import type { Request, Response } from 'express';
import { Model } from 'mongoose';
import { RoleType } from '../../../common/enums/role.enum';
import type { UserDocument } from '../../auth/schemas/user.schema';
import {
  SubscriptionPlan,
  SubscriptionPlanDocument,
} from '../../subscription/schemas/subscription-plan.schema';
import { ChatMessageDto } from '../dto/ai.dto';
import pbAiConfig from '../pb-ai.config';
import { PbAiClient } from '../pb-ai.client';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIER_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

interface UpstreamConversation {
  conversation_id: string;
  messages: Array<{
    id: number | null;
    role: string;
    content: string;
    tools_used: string[];
    created_at: string | null;
  }>;
}

@Injectable()
export class AiChatService {
  private readonly logger = new Logger(AiChatService.name);

  constructor(
    private readonly pbAiClient: PbAiClient,
    @InjectModel(SubscriptionPlan.name)
    private readonly planModel: Model<SubscriptionPlanDocument>,
    @Inject(pbAiConfig.KEY)
    private readonly config: ConfigType<typeof pbAiConfig>,
  ) {}

  async resolveCaller(
    user: UserDocument,
  ): Promise<{ userId: string; userTier: string }> {
    const userId = String(user._id);
    let rawTier =
      user.role === RoleType.ADMIN
        ? 'admin'
        : (user.subscriptionTier || 'Essential').trim();

    if (user.role !== RoleType.ADMIN) {
      const notExpired =
        !user.subscriptionExpireDate ||
        new Date(user.subscriptionExpireDate).getTime() > Date.now();
      if (user.hasActiveSubscription && user.currentPlan && notExpired) {
        const plan = await this.planModel
          .findById(user.currentPlan)
          .select('name')
          .lean();
        if (plan?.name) {
          rawTier = plan.name.trim();
        }
      }
    }

    return { userId, userTier: this.toAiTier(rawTier) };
  }

  /**
   * The AI service accepts no spaces in a tier name, so an unmapped plan such as
   * "Founding Members" is sent as Essential, through the same tier map.
   */
  private toAiTier(tier: string): string {
    const mapped = this.config.tierMap?.[tier.toLowerCase()];
    if (mapped) return mapped;
    if (TIER_REGEX.test(tier)) return tier;
    return this.config.tierMap?.essential || 'Essential';
  }

  async streamChat(
    user: UserDocument,
    dto: ChatMessageDto,
    req: Request,
    res: Response,
  ): Promise<void> {
    const { userId, userTier } = await this.resolveCaller(user);
    const abortController = new AbortController();

    const onClientDisconnect = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on('close', onClientDisconnect);

    try {
      if (res.writableEnded) {
        abortController.abort();
        return;
      }

      const upstreamRes = await this.pbAiClient.streamChat({
        userId,
        userTier,
        message: dto.message,
        conversationId: dto.conversationId,
        signal: abortController.signal,
      });

      if (!upstreamRes.ok) {
        const err = await this.pbAiClient.parseError(upstreamRes, '/v1/chat');
        if (err.retryAfter) {
          res.setHeader('Retry-After', err.retryAfter);
        }
        res.status(err.getStatus()).json({
          statusCode: err.getStatus(),
          success: false,
          code: err.code,
          message: err.message,
          errorSources: [{ path: '', message: err.message }],
          ...(err.details ? { details: err.details } : {}),
          ...(err.flags ? { flags: err.flags } : {}),
        });
        return;
      }

      if (!upstreamRes.body) {
        res.status(503).json({
          statusCode: 503,
          success: false,
          code: 'LLM_UNAVAILABLE',
          message: 'AI service returned an empty stream',
          errorSources: [
            { path: '', message: 'AI service returned an empty stream' },
          ],
        });
        return;
      }

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const reader = upstreamRes.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && !res.writableEnded) {
            res.write(Buffer.from(value));
          }
        }
      } catch (streamErr: unknown) {
        if (!abortController.signal.aborted) {
          const name =
            streamErr instanceof Error ? streamErr.name : 'StreamError';
          this.logger.warn(`SSE stream interrupted: ${name}`);
        }
      } finally {
        reader.releaseLock();
        if (!res.writableEnded) {
          res.end();
        }
      }
    } finally {
      res.off('close', onClientDisconnect);
    }
  }

  async getConversation(user: UserDocument, conversationId: string) {
    if (!UUID_REGEX.test(conversationId)) {
      throw new BadRequestException('Invalid conversationId (expected UUID)');
    }
    const { userId, userTier } = await this.resolveCaller(user);
    const upstream = await this.pbAiClient.requestJson<UpstreamConversation>(
      `/v1/chat/conversations/${conversationId}`,
      {
        method: 'GET',
        headers: {
          'X-User-Id': userId,
          'X-User-Tier': userTier,
        },
      },
    );

    return {
      message: 'Conversation fetched successfully',
      data: {
        conversationId: upstream.conversation_id,
        messages: (upstream.messages ?? []).map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          toolsUsed: m.tools_used ?? [],
          createdAt: m.created_at,
        })),
      },
    };
  }
}
