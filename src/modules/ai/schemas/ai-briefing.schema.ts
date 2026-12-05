import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type AiBriefingDocument = HydratedDocument<AiBriefing>;

export const BRIEFING_TYPES = [
  'morning_snapshot',
  'daily_briefing',
  'weekly_wrap',
  'week_ahead',
] as const;
export type BriefingType = (typeof BRIEFING_TYPES)[number];

export const BRIEFING_STATUSES = [
  'draft',
  'needs_review',
  'approved',
  'published',
  'rejected',
] as const;
export type BriefingStatus = (typeof BRIEFING_STATUSES)[number];

@Schema({ _id: false })
export class AiBriefingSection {
  @Prop({ type: String, required: true })
  heading: string;

  @Prop({ type: String, required: true })
  body: string;
}

@Schema({ timestamps: true, collection: 'ai_briefings' })
export class AiBriefing {
  @Prop({ type: String, required: true })
  aiDraftId: string;

  @Prop({ type: String, enum: BRIEFING_TYPES, required: true, index: true })
  briefingType: BriefingType;

  @Prop({ type: String, required: true, index: true })
  date: string;

  @Prop({
    type: String,
    enum: BRIEFING_STATUSES,
    default: 'draft',
    index: true,
  })
  status: BriefingStatus;

  @Prop({ type: String, required: true })
  title: string;

  @Prop({ type: String, required: true })
  summary: string;

  @Prop({ type: [AiBriefingSection], default: [] })
  sections: AiBriefingSection[];

  @Prop({ type: [String], default: [] })
  tickersMentioned: string[];

  @Prop({ type: [String], default: [] })
  dataGaps: string[];

  @Prop({ type: [String], default: [] })
  guardrailFlags: string[];

  @Prop({ type: String, required: true })
  markdown: string;

  @Prop({ type: String })
  editedMarkdown?: string;

  @Prop({ type: String, required: true })
  disclaimer: string;

  @Prop({ type: String, required: true })
  model: string;

  @Prop({ type: String, required: true })
  promptVersion: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  generatedBy: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User' })
  approvedBy?: Types.ObjectId;

  @Prop({ type: Date })
  approvedAt?: Date;

  @Prop({ type: Date })
  publishedAt?: Date;

  @Prop({ type: String })
  rejectReason?: string;
}

export const AiBriefingSchema = SchemaFactory.createForClass(AiBriefing);
AiBriefingSchema.index({ status: 1, briefingType: 1, createdAt: -1 });
