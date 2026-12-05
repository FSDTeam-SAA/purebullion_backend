import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import pbAiConfig from './pb-ai.config';
import { PbAiException } from './pb-ai.exception';

interface UpstreamErrorPayload {
  error?: {
    code?: string;
    message?: string;
    details?: unknown[];
    flags?: string[];
  };
}

export interface StreamChatParams {
  userId: string;
  userTier: string;
  message: string;
  conversationId?: string;
  signal?: AbortSignal;
}

@Injectable()
export class PbAiClient {
  private readonly logger = new Logger(PbAiClient.name);

  constructor(
    @Inject(pbAiConfig.KEY)
    private readonly config: ConfigType<typeof pbAiConfig>,
  ) {}

  private assertConfigured(): { baseUrl: string; serviceToken: string } {
    if (!this.config.baseUrl || !this.config.serviceToken) {
      this.logger.warn(
        'PB_AI_BASE_URL or PB_AI_SERVICE_TOKEN is not configured — failing closed',
      );
      throw PbAiException.notConfigured();
    }
    return {
      baseUrl: this.config.baseUrl,
      serviceToken: this.config.serviceToken,
    };
  }

  async parseError(res: Response, path: string): Promise<PbAiException> {
    const retryAfter = res.headers.get('retry-after') ?? undefined;
    let payload: UpstreamErrorPayload | null = null;
    try {
      payload = (await res.json()) as UpstreamErrorPayload;
    } catch {
      payload = null;
    }

    const code = payload?.error?.code || 'INTERNAL_ERROR';
    const message =
      payload?.error?.message || `AI service returned HTTP ${res.status}`;
    const details = Array.isArray(payload?.error?.details)
      ? payload.error.details
      : undefined;
    const flags = Array.isArray(payload?.error?.flags)
      ? payload.error.flags
      : undefined;

    if (res.status === Number(HttpStatus.UNAUTHORIZED)) {
      this.logger.error(
        `AI service rejected service token (401) on ${path} — check PB_AI_SERVICE_TOKEN`,
      );
      return new PbAiException(
        'LLM_UNAVAILABLE',
        'AI service authentication is misconfigured',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    this.logger.warn(
      `AI service ${path} returned HTTP ${res.status} (${code})`,
    );

    return new PbAiException(
      code,
      message,
      res.status,
      details,
      flags,
      retryAfter,
    );
  }

  async requestJson<T>(
    path: string,
    options: {
      method?: 'GET' | 'POST';
      body?: unknown;
      headers?: Record<string, string>;
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    const { baseUrl, serviceToken } = this.assertConfigured();
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      options.timeoutMs ?? this.config.timeoutMs,
    );

    const headers: Record<string, string> = {
      Authorization: `Bearer ${serviceToken}`,
      ...(options.headers ?? {}),
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers,
        body:
          options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch (err: unknown) {
      const name = err instanceof Error ? err.name : 'Error';
      this.logger.warn(`AI service ${path} request failed: ${name}`);
      throw PbAiException.unavailable();
    } finally {
      clearTimeout(timeout);
    }

    if (!res.ok) {
      throw await this.parseError(res, path);
    }

    return (await res.json()) as T;
  }

  async streamChat(params: StreamChatParams): Promise<Response> {
    const { baseUrl, serviceToken } = this.assertConfigured();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);

    const onParentAbort = () => controller.abort();
    if (params.signal) {
      if (params.signal.aborted) {
        clearTimeout(timeout);
        controller.abort();
      } else {
        params.signal.addEventListener('abort', onParentAbort, { once: true });
      }
    }

    const body: Record<string, unknown> = { message: params.message };
    if (params.conversationId) {
      body.conversation_id = params.conversationId;
    }

    try {
      const res = await fetch(`${baseUrl}/v1/chat`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${serviceToken}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'X-User-Id': params.userId,
          'X-User-Tier': params.userTier,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (params.signal) {
        params.signal.removeEventListener('abort', onParentAbort);
      }
      return res;
    } catch (err: unknown) {
      clearTimeout(timeout);
      if (params.signal) {
        params.signal.removeEventListener('abort', onParentAbort);
      }
      const name = err instanceof Error ? err.name : 'Error';
      this.logger.warn(`AI service /v1/chat stream failed: ${name}`);
      throw PbAiException.unavailable();
    }
  }

  async healthReady(): Promise<{
    reachable: boolean;
    status: string;
    checks: Record<string, boolean>;
  }> {
    if (!this.config.baseUrl) {
      return { reachable: false, status: 'unconfigured', checks: {} };
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${this.config.baseUrl}/health/ready`, {
        signal: controller.signal,
      });
      const json = (await res.json().catch(() => null)) as {
        status?: string;
        checks?: Record<string, boolean>;
      } | null;
      return {
        reachable: true,
        status: json?.status || (res.ok ? 'ok' : 'degraded'),
        checks: json?.checks ?? {},
      };
    } catch {
      return { reachable: false, status: 'unreachable', checks: {} };
    } finally {
      clearTimeout(timeout);
    }
  }
}
