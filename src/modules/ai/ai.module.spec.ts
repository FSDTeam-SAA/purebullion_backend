import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Types } from 'mongoose';
import request from 'supertest';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ResponseInterceptor } from '../../common/interceptors/response.interceptor';
import { RoleType } from '../../common/enums/role.enum';
import { NewsArticle } from '../news/schemas/news-article.schema';
import { SignalsService } from '../signals/signals.service';
import { SubscriptionPlan } from '../subscription/schemas/subscription-plan.schema';
import { AiAdminController } from './controllers/ai-admin.controller';
import { AiBriefingsController } from './controllers/ai-briefings.controller';
import { AiChatController } from './controllers/ai-chat.controller';
import { BriefingsController } from './controllers/briefings.controller';
import pbAiConfig from './pb-ai.config';
import { PbAiClient } from './pb-ai.client';
import { AiBriefing } from './schemas/ai-briefing.schema';
import { AiAdminService } from './services/ai-admin.service';
import { AiBriefingsService } from './services/ai-briefings.service';
import { AiChatService } from './services/ai-chat.service';

const USER_ID = new Types.ObjectId();
const ADMIN_ID = new Types.ObjectId();

let currentUser: any = null;

class MockJwtAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (!currentUser) return false;
    context.switchToHttp().getRequest().user = currentUser;
    return true;
  }
}

describe('AiModule (HTTP & Services)', () => {
  let app: INestApplication;
  const originalFetch = global.fetch;

  const briefingModel = {
    create: jest.fn(),
    countDocuments: jest.fn(),
    find: jest.fn(),
    findById: jest.fn(),
  };

  const newsModel = {
    findById: jest.fn(),
  };

  const planModel = {
    findById: jest.fn(),
  };

  const signalsService = {
    updateSignal: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 2 }])],
      controllers: [
        AiChatController,
        AiBriefingsController,
        BriefingsController,
        AiAdminController,
      ],
      providers: [
        PbAiClient,
        AiChatService,
        AiBriefingsService,
        AiAdminService,
        {
          provide: pbAiConfig.KEY,
          useValue: {
            baseUrl: 'http://ai.internal:8000',
            serviceToken: 'test-pb-ai-token',
            timeoutMs: 10000,
            tierMap: {},
          },
        },
        { provide: getModelToken(AiBriefing.name), useValue: briefingModel },
        { provide: getModelToken(NewsArticle.name), useValue: newsModel },
        { provide: getModelToken(SubscriptionPlan.name), useValue: planModel },
        { provide: SignalsService, useValue: signalsService },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        RolesGuard,
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(MockJwtAuthGuard)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    app.useGlobalFilters(
      new GlobalExceptionFilter({
        get: () => 'test',
      } as unknown as ConfigService),
    );
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.init();
  });

  afterAll(async () => {
    global.fetch = originalFetch;
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    currentUser = {
      _id: USER_ID,
      role: RoleType.USER,
      subscriptionTier: 'Professional',
    };
  });

  describe('POST /api/v1/ai/chat', () => {
    it('validates body and rejects empty message', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/ai/chat')
        .send({ message: '' });
      expect(res.status).toBe(400);
    });

    it('streams SSE events and sends X-User-Id / X-User-Tier from JWT user', async () => {
      const ssePayload =
        'event: meta\ndata: {"conversation_id":"11111111-1111-4111-8111-111111111111"}\n\n' +
        'event: token\ndata: {"text":"Hello"}\n\n' +
        'event: done\ndata: {"conversation_id":"11111111-1111-4111-8111-111111111111","message_id":1,"replaced":false,"usage":{"input_tokens":5,"output_tokens":2}}\n\n';

      const fetchMock = jest.fn().mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(ssePayload));
              controller.close();
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          },
        ),
      );
      global.fetch = fetchMock as any;

      const res = await request(app.getHttpServer())
        .post('/api/v1/ai/chat')
        .send({ message: 'What is AAPL trading at?' });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      expect(res.text).toContain('event: meta');
      expect(res.text).toContain('event: token');
      expect(res.text).toContain('event: done');

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('http://ai.internal:8000/v1/chat');
      expect(init.headers['X-User-Id']).toBe(String(USER_ID));
      expect(init.headers['X-User-Tier']).toBe('Professional');
      expect(init.headers['Authorization']).toBe('Bearer test-pb-ai-token');
    });

    it('passes through 429 JSON error and Retry-After header before streaming', async () => {
      global.fetch = jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: 'RATE_LIMITED', message: 'Daily limit reached' },
          }),
          {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': '120',
            },
          },
        ),
      ) as any;

      const res = await request(app.getHttpServer())
        .post('/api/v1/ai/chat')
        .send({ message: 'Hello' });

      expect(res.status).toBe(429);
      expect(res.headers['retry-after']).toBe('120');
      expect(res.body).toMatchObject({
        statusCode: 429,
        success: false,
        code: 'RATE_LIMITED',
        message: 'Daily limit reached',
      });
    });

    it('maps upstream 401 service-token failure to 503 instead of logging out user', async () => {
      global.fetch = jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 'UNAUTHORIZED',
              message: 'Missing or invalid service token',
            },
          }),
          {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      ) as any;

      const res = await request(app.getHttpServer())
        .post('/api/v1/ai/chat')
        .send({ message: 'Hello' });

      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({
        statusCode: 503,
        success: false,
        code: 'LLM_UNAVAILABLE',
      });
    });

    it('sends X-User-Tier=admin when caller is ADMIN', async () => {
      currentUser = {
        _id: ADMIN_ID,
        role: RoleType.ADMIN,
        subscriptionTier: 'Essential',
      };
      const fetchMock = jest.fn().mockResolvedValue(
        new Response('event: done\ndata: {}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );
      global.fetch = fetchMock as any;

      await request(app.getHttpServer())
        .post('/api/v1/ai/chat')
        .send({ message: 'Test' });

      expect(fetchMock.mock.calls[0][1].headers['X-User-Tier']).toBe('admin');
    });

    it('resolves active currentPlan name when user.subscriptionTier is outdated', async () => {
      const planId = new Types.ObjectId();
      currentUser = {
        _id: USER_ID,
        role: RoleType.USER,
        subscriptionTier: 'Essential',
        hasActiveSubscription: true,
        currentPlan: planId,
        subscriptionExpireDate: new Date(Date.now() + 86400000),
      };
      planModel.findById.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({ name: 'Elite' }),
        }),
      });
      const fetchMock = jest.fn().mockResolvedValue(
        new Response('event: done\ndata: {}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );
      global.fetch = fetchMock as any;

      await request(app.getHttpServer())
        .post('/api/v1/ai/chat')
        .send({ message: 'Test active plan' });

      expect(planModel.findById).toHaveBeenCalledWith(planId);
      expect(fetchMock.mock.calls[0][1].headers['X-User-Tier']).toBe('Elite');
    });
  });

  describe('GET /api/v1/ai/chat/conversations/:id', () => {
    it('rejects non-UUID conversationId', async () => {
      const res = await request(app.getHttpServer()).get(
        '/api/v1/ai/chat/conversations/not-a-uuid',
      );
      expect(res.status).toBe(400);
    });

    it('proxies and maps conversation history', async () => {
      const convId = '11111111-1111-4111-8111-111111111111';
      global.fetch = jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            conversation_id: convId,
            messages: [
              {
                id: 1,
                role: 'user',
                content: 'Hi',
                tools_used: [],
                created_at: '2026-12-03T10:00:00Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ) as any;

      const res = await request(app.getHttpServer()).get(
        `/api/v1/ai/chat/conversations/${convId}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        conversationId: convId,
        messages: [{ id: 1, role: 'user', content: 'Hi', toolsUsed: [] }],
      });
    });
  });

  describe('Admin Briefings & Lifecycle', () => {
    it('denies non-admin access to admin AI routes', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/admin/ai/briefings')
        .expect(403);
      expect(res.body.code).toBe('FORBIDDEN');
    });

    it('re-appends disclaimer on edit if admin removed it', async () => {
      currentUser = { _id: ADMIN_ID, role: RoleType.ADMIN };
      const briefingId = new Types.ObjectId();
      const doc = {
        _id: briefingId,
        status: 'draft',
        title: 'Old',
        summary: 'Old',
        disclaimer: 'Research only.',
        editedMarkdown: '',
        save: jest.fn().mockResolvedValue(true),
      };
      briefingModel.findById.mockResolvedValue(doc);

      const res = await request(app.getHttpServer())
        .patch(`/api/v1/admin/ai/briefings/${briefingId}`)
        .send({ editedMarkdown: '# Updated heading\nBody text' });

      expect(res.status).toBe(200);
      expect(doc.editedMarkdown).toBe(
        '# Updated heading\nBody text\n\nResearch only.',
      );
    });

    it('requires reviewedFlags=true before approving needs_review draft', async () => {
      currentUser = { _id: ADMIN_ID, role: RoleType.ADMIN };
      const briefingId = new Types.ObjectId();
      briefingModel.findById.mockResolvedValue({
        _id: briefingId,
        status: 'needs_review',
        save: jest.fn(),
      });

      const res = await request(app.getHttpServer())
        .post(`/api/v1/admin/ai/briefings/${briefingId}/approve`)
        .send({});
      expect(res.status).toBe(400);
    });

    it('only allows publishing from approved status', async () => {
      currentUser = { _id: ADMIN_ID, role: RoleType.ADMIN };
      const briefingId = new Types.ObjectId();
      briefingModel.findById.mockResolvedValue({
        _id: briefingId,
        status: 'draft',
        save: jest.fn(),
      });

      const res = await request(app.getHttpServer()).post(
        `/api/v1/admin/ai/briefings/${briefingId}/publish`,
      );
      expect(res.status).toBe(400);
    });
  });

  describe('Admin Signals & Knowledge', () => {
    it('applies signal rationale via SignalsService.updateSignal', async () => {
      currentUser = { _id: ADMIN_ID, role: RoleType.ADMIN };
      signalsService.updateSignal.mockResolvedValue({
        message: 'Signal updated successfully',
        data: { signalId: 'PB-2481', signalRationale: 'Updated text' },
      });

      const res = await request(app.getHttpServer())
        .post('/api/v1/admin/ai/signals/PB-2481/rationale/apply')
        .send({ rationale: 'Updated text' });

      expect(res.status).toBe(201);
      expect(signalsService.updateSignal).toHaveBeenCalledWith('PB-2481', {
        signalRationale: 'Updated text',
      });
    });

    it('rejects news ingest if isDeskPublication is false', async () => {
      currentUser = { _id: ADMIN_ID, role: RoleType.ADMIN };
      const newsId = new Types.ObjectId();
      newsModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: newsId,
          title: 'Reuters wire',
          isDeskPublication: false,
          summary: 'External text',
        }),
      });

      const res = await request(app.getHttpServer())
        .post(`/api/v1/admin/ai/knowledge/ingest/news/${newsId}`)
        .send({});

      expect(res.status).toBe(400);
    });
  });

  describe('PbAiClient fail-closed', () => {
    it('fails closed with 503 when PB_AI_SERVICE_TOKEN is empty', async () => {
      const client = new PbAiClient({
        baseUrl: 'http://localhost:8000',
        serviceToken: '',
        timeoutMs: 5000,
        tierMap: {},
      });
      await expect(client.requestJson('/v1/signals/rationale')).rejects.toThrow(
        'AI service is not configured',
      );
    });

    it('maps user tier via PB_AI_TIER_MAP when configured', async () => {
      const chatService = new AiChatService(
        {} as PbAiClient,
        planModel as any,
        {
          baseUrl: 'http://localhost:8000',
          serviceToken: 'tok',
          timeoutMs: 5000,
          tierMap: { professional: 'pro', essential: 'basic' },
        },
      );
      const res = await chatService.resolveCaller({
        _id: USER_ID,
        role: RoleType.USER,
        subscriptionTier: 'Professional',
      } as any);
      expect(res.userTier).toBe('pro');
    });

    it.each([
      ['uses the mapped tier of a plan name with a space', 'pro'],
      ['sends an unmapped plan name with a space as mapped Essential', 'basic'],
    ])('%s', async (_title, expected) => {
      const chatService = new AiChatService(
        {} as PbAiClient,
        planModel as any,
        {
          baseUrl: 'http://localhost:8000',
          serviceToken: 'tok',
          timeoutMs: 5000,
          tierMap: {
            essential: 'basic',
            ...(expected === 'pro' ? { 'founding members': 'pro' } : {}),
          },
        },
      );
      const res = await chatService.resolveCaller({
        _id: USER_ID,
        role: RoleType.USER,
        subscriptionTier: 'Founding Members',
      } as any);
      expect(res.userTier).toBe(expected);
    });
  });
});
