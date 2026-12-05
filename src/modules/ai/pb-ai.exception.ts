import { HttpException, HttpStatus } from '@nestjs/common';

export class PbAiException extends HttpException {
  constructor(
    public readonly code: string,
    message: string,
    status: HttpStatus,
    public readonly details?: unknown[],
    public readonly flags?: string[],
    public readonly retryAfter?: string,
  ) {
    super(
      {
        code,
        message,
        ...(details ? { details } : {}),
        ...(flags ? { flags } : {}),
      },
      status,
    );
  }

  static notConfigured() {
    return new PbAiException(
      'LLM_UNAVAILABLE',
      'AI service is not configured',
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }

  static unavailable(message = 'AI service is temporarily unavailable') {
    return new PbAiException(
      'LLM_UNAVAILABLE',
      message,
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
}
