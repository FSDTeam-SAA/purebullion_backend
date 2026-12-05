import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';
import { PbAiException } from '../pb-ai.exception';

type ErrorSource = { path: string; message: string };

const DEFAULT_CODES: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]: 'VALIDATION_ERROR',
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.UNPROCESSABLE_ENTITY]: 'VALIDATION_ERROR',
  [HttpStatus.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'LLM_UNAVAILABLE',
};

@Catch()
export class PbAiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PbAiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) {
      return;
    }

    let statusCode: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'Something went wrong!';
    let errorSources: ErrorSource[] | undefined;
    let details: unknown[] | undefined;
    let flags: string[] | undefined;

    if (exception instanceof PbAiException) {
      statusCode = exception.getStatus();
      code = exception.code;
      message = exception.message;
      details = exception.details;
      flags = exception.flags;
      if (exception.retryAfter) {
        response.setHeader('Retry-After', exception.retryAfter);
      }
    } else if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const res = exception.getResponse() as
        | string
        | { code?: string; message?: string | string[] };
      code =
        (typeof res === 'object' && res?.code) ||
        DEFAULT_CODES[statusCode] ||
        'INTERNAL_ERROR';
      if (typeof res === 'string') {
        message = res;
      } else if (Array.isArray(res?.message)) {
        message = 'Validation failed';
        errorSources = res.message.map((msg) => ({ path: '', message: msg }));
      } else {
        message = res?.message || exception.message;
      }
    } else {
      this.logger.error(
        `Unhandled error in AI proxy: ${exception instanceof Error ? exception.name : 'unknown'}`,
      );
    }

    return response.status(statusCode).json({
      statusCode,
      success: false,
      code,
      message,
      errorSources: errorSources ?? [{ path: '', message }],
      ...(details ? { details } : {}),
      ...(flags ? { flags } : {}),
    });
  }
}
