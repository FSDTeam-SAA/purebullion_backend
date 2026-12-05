import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  NewsArticle,
  NewsArticleDocument,
} from '../../news/schemas/news-article.schema';
import { SignalsService } from '../../signals/signals.service';
import { ApplySignalRationaleDto, IngestKnowledgeDto } from '../dto/ai.dto';
import { PbAiClient } from '../pb-ai.client';

const SIGNAL_ID_PATTERN = /^[A-Za-z0-9\-_]{1,32}$/;

interface UpstreamRationale {
  id: string;
  signal_id: string;
  rationale: string;
  sms_line: string;
  disclaimer: string;
  model: string;
  prompt_version: string;
}

interface UpstreamIngest {
  source_id: string;
  document_id: string | null;
  chunks: number;
  unchanged: boolean;
}

@Injectable()
export class AiAdminService {
  constructor(
    private readonly pbAiClient: PbAiClient,
    private readonly signalsService: SignalsService,
    @InjectModel(NewsArticle.name)
    private readonly newsModel: Model<NewsArticleDocument>,
  ) {}

  async generateSignalRationale(signalId: string) {
    this.assertSignalId(signalId);
    const upstream = await this.pbAiClient.requestJson<UpstreamRationale>(
      '/v1/signals/rationale',
      {
        method: 'POST',
        body: { signal_id: signalId },
      },
    );

    return {
      message: 'Signal rationale generated successfully',
      data: {
        id: upstream.id,
        signalId: upstream.signal_id,
        rationale: upstream.rationale,
        smsLine: upstream.sms_line,
        disclaimer: upstream.disclaimer,
        model: upstream.model,
        promptVersion: upstream.prompt_version,
      },
    };
  }

  async applySignalRationale(signalId: string, dto: ApplySignalRationaleDto) {
    this.assertSignalId(signalId);
    return this.signalsService.updateSignal(signalId, {
      signalRationale: dto.rationale,
    });
  }

  async ingestKnowledge(dto: IngestKnowledgeDto) {
    const upstream = await this.pbAiClient.requestJson<UpstreamIngest>(
      '/v1/knowledge/ingest',
      {
        method: 'POST',
        body: {
          source_id: dto.sourceId,
          title: dto.title,
          content_type: dto.contentType,
          content: dto.content,
          ...(dto.url ? { url: dto.url } : {}),
          ...(dto.publishedAt ? { published_at: dto.publishedAt } : {}),
          force: Boolean(dto.force),
        },
      },
    );

    return {
      message: 'Knowledge item ingested successfully',
      data: {
        sourceId: upstream.source_id,
        documentId: upstream.document_id,
        chunks: upstream.chunks,
        unchanged: upstream.unchanged,
      },
    };
  }

  async ingestNewsArticle(newsId: string, force = false) {
    if (!Types.ObjectId.isValid(newsId)) {
      throw new BadRequestException('Invalid news article ID');
    }

    const article = await this.newsModel.findById(newsId).lean();
    if (!article) {
      throw new NotFoundException('News article not found');
    }
    if (!article.isDeskPublication) {
      throw new BadRequestException(
        'Only Pure Bullion desk publications (isDeskPublication: true) may be ingested',
      );
    }

    const content = (article.content || article.summary || '').trim();
    if (!content) {
      throw new BadRequestException('News article has no ingestible content');
    }

    return this.ingestKnowledge({
      sourceId: `news:${String(article._id)}`,
      title: article.title,
      contentType: 'commentary',
      content,
      url: article.url || undefined,
      publishedAt: article.publishedAt
        ? new Date(article.publishedAt).toISOString()
        : undefined,
      force,
    });
  }

  async health() {
    const data = await this.pbAiClient.healthReady();
    return {
      message: 'AI service status fetched',
      data,
    };
  }

  private assertSignalId(signalId: string) {
    if (!SIGNAL_ID_PATTERN.test(signalId)) {
      throw new BadRequestException(
        'Invalid signalId format (expected ^[A-Za-z0-9\\-_]{1,32}$)',
      );
    }
  }
}
