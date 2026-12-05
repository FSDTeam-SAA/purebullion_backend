import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  BRIEFING_STATUSES,
  BRIEFING_TYPES,
  type BriefingStatus,
  type BriefingType,
} from '../schemas/ai-briefing.schema';

export class GenerateBriefingDto {
  @IsEnum(BRIEFING_TYPES)
  briefingType: BriefingType;
}

export class GetBriefingsQueryDto {
  @IsOptional()
  @IsEnum(BRIEFING_STATUSES)
  status?: BriefingStatus;

  @IsOptional()
  @IsEnum(BRIEFING_TYPES)
  briefingType?: BriefingType;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 10;
}

export class GetPublishedBriefingsQueryDto {
  @IsOptional()
  @IsEnum(BRIEFING_TYPES)
  type?: BriefingType;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number = 5;
}

export class UpdateBriefingDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  title?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  summary?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100000)
  editedMarkdown?: string;
}

export class ApproveBriefingDto {
  @IsOptional()
  @IsBoolean()
  reviewedFlags?: boolean;
}

export class RejectBriefingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}

export class ApplySignalRationaleDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  rationale: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  smsLine?: string;
}

export class IngestKnowledgeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  sourceId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  title: string;

  @IsEnum(['commentary', 'methodology', 'education'])
  contentType: 'commentary' | 'methodology' | 'education';

  @IsString()
  @IsNotEmpty()
  @MaxLength(500000)
  content: string;

  @IsOptional()
  @IsUrl()
  @MaxLength(1000)
  url?: string;

  @IsOptional()
  @IsString()
  publishedAt?: string;

  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class IngestNewsDto {
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class ChatMessageDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(8000)
  message: string;

  @IsOptional()
  @IsUUID()
  conversationId?: string;
}
