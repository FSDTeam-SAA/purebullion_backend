import { registerAs } from '@nestjs/config';

const TIER_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

function parseTierMap(raw: string | undefined): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && TIER_REGEX.test(v.trim())) {
        result[k.trim().toLowerCase()] = v.trim();
      }
    }
    return result;
  } catch {
    return {};
  }
}

export default registerAs('pbAi', () => ({
  baseUrl: (process.env.PB_AI_BASE_URL || '').trim().replace(/\/+$/, ''),
  serviceToken: (process.env.PB_AI_SERVICE_TOKEN || '').trim(),
  timeoutMs: Math.max(
    1000,
    parseInt(process.env.PB_AI_TIMEOUT_MS || '120000', 10) || 120000,
  ),
  tierMap: parseTierMap(process.env.PB_AI_TIER_MAP),
}));
