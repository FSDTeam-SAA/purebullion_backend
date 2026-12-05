import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  createMeta,
  createPaginationInfo,
} from '../../../common/utils/pagination.util';
import { PbAiClient } from '../pb-ai.client';
import {
  ApproveBriefingDto,
  GenerateBriefingDto,
  GetBriefingsQueryDto,
  GetPublishedBriefingsQueryDto,
  RejectBriefingDto,
  UpdateBriefingDto,
} from '../dto/ai.dto';
import {
  AiBriefing,
  AiBriefingDocument,
  BriefingType,
} from '../schemas/ai-briefing.schema';

interface UpstreamBriefingDraft {
  id: string;
  briefing_type: BriefingType;
  date: string;
  status: 'draft' | 'needs_review';
  title: string;
  summary: string;
  sections: Array<{ heading: string; body: string }>;
  tickers_mentioned: string[];
  data_gaps: string[];
  markdown: string;
  disclaimer: string;
  guardrail_flags: string[];
  model: string;
  prompt_version: string;
}

@Injectable()
export class AiBriefingsService {
  constructor(
    @InjectModel(AiBriefing.name)
    private readonly briefingModel: Model<AiBriefingDocument>,
    private readonly pbAiClient: PbAiClient,
  ) {}

  async generate(dto: GenerateBriefingDto, adminId: Types.ObjectId) {
    const upstream = await this.pbAiClient.requestJson<UpstreamBriefingDraft>(
      '/v1/briefings/generate',
      {
        method: 'POST',
        body: { briefing_type: dto.briefingType },
      },
    );

    const status =
      upstream.status === 'needs_review' ? 'needs_review' : 'draft';

    const created = await this.briefingModel.create({
      aiDraftId: upstream.id,
      briefingType: upstream.briefing_type,
      date: upstream.date,
      status,
      title: upstream.title,
      summary: upstream.summary,
      sections: upstream.sections ?? [],
      tickersMentioned: upstream.tickers_mentioned ?? [],
      dataGaps: upstream.data_gaps ?? [],
      guardrailFlags: upstream.guardrail_flags ?? [],
      markdown: upstream.markdown,
      disclaimer: upstream.disclaimer,
      model: upstream.model,
      promptVersion: upstream.prompt_version,
      generatedBy: adminId,
    });

    return {
      message: 'Briefing draft generated successfully',
      data: created,
    };
  }

  async list(query: GetBriefingsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;
    if (query.briefingType) filter.briefingType = query.briefingType;

    const [total, briefings] = await Promise.all([
      this.briefingModel.countDocuments(filter),
      this.briefingModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    return {
      message: 'Briefings fetched successfully',
      meta: createMeta(page, limit, total),
      data: {
        briefings,
        paginationInfo: createPaginationInfo(page, limit, total),
      },
    };
  }

  async getById(id: string) {
    const doc = await this.findOrThrow(id);
    return {
      message: 'Briefing fetched successfully',
      data: doc,
    };
  }

  async update(id: string, dto: UpdateBriefingDto) {
    const doc = await this.findOrThrow(id);
    if (doc.status !== 'draft' && doc.status !== 'needs_review') {
      throw new BadRequestException(
        'Only draft or needs_review briefings can be edited',
      );
    }

    if (dto.title !== undefined) doc.title = dto.title;
    if (dto.summary !== undefined) doc.summary = dto.summary;
    if (dto.editedMarkdown !== undefined) {
      doc.editedMarkdown = this.ensureDisclaimer(
        dto.editedMarkdown,
        doc.disclaimer,
      );
    }

    await doc.save();
    return {
      message: 'Briefing draft updated successfully',
      data: doc,
    };
  }

  async approve(id: string, adminId: Types.ObjectId, dto?: ApproveBriefingDto) {
    const doc = await this.findOrThrow(id);
    if (doc.status !== 'draft' && doc.status !== 'needs_review') {
      throw new BadRequestException(
        `Cannot approve briefing from status "${doc.status}"`,
      );
    }
    if (doc.status === 'needs_review' && dto?.reviewedFlags !== true) {
      throw new BadRequestException(
        'Guardrail flags must be reviewed and confirmed (reviewedFlags: true) before approving',
      );
    }

    doc.status = 'approved';
    doc.approvedBy = adminId;
    doc.approvedAt = new Date();
    await doc.save();

    return {
      message: 'Briefing approved successfully',
      data: doc,
    };
  }

  async publish(id: string) {
    const doc = await this.findOrThrow(id);
    if (doc.status !== 'approved') {
      throw new BadRequestException('Only approved briefings can be published');
    }

    doc.status = 'published';
    doc.publishedAt = new Date();
    await doc.save();

    return {
      message: 'Briefing published successfully',
      data: doc,
    };
  }

  async reject(id: string, dto: RejectBriefingDto) {
    const doc = await this.findOrThrow(id);
    if (doc.status === 'published') {
      throw new BadRequestException('Published briefings cannot be rejected');
    }

    doc.status = 'rejected';
    doc.rejectReason = dto.reason;
    await doc.save();

    return {
      message: 'Briefing rejected',
      data: doc,
    };
  }

  async listPublished(query: GetPublishedBriefingsQueryDto) {
    const limit = query.limit ?? 5;
    const filter: Record<string, unknown> = { status: 'published' };
    if (query.type) filter.briefingType = query.type;

    const briefings = await this.briefingModel
      .find(filter)
      .sort({ publishedAt: -1, createdAt: -1 })
      .limit(limit)
      .lean();

    return {
      message: 'Published briefings fetched successfully',
      data: briefings,
    };
  }

  private async findOrThrow(id: string): Promise<AiBriefingDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid briefing ID');
    }
    const doc = await this.briefingModel.findById(id);
    if (!doc) {
      throw new NotFoundException('Briefing not found');
    }
    return doc;
  }

  private ensureDisclaimer(markdown: string, disclaimer: string): string {
    const trimmedMd = markdown.trimEnd();
    const trimmedDisclaimer = (disclaimer || '').trim();
    if (!trimmedDisclaimer) return trimmedMd;
    if (trimmedMd.endsWith(trimmedDisclaimer)) return trimmedMd;
    return `${trimmedMd}\n\n${trimmedDisclaimer}`;
  }
}
