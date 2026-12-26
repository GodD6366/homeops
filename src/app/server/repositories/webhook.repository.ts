import type { DatabaseClient } from '@/app/server/repositories/types';

/** Webhook 领域：配置（webhook_configs）与调用历史（webhook_records）。 */

export interface WebhookConfigRow {
  id: number;
  type: string;
  model: string;
  enabled: boolean;
  updatedAt: bigint;
}

export interface WebhookRecordRow {
  id: number;
  type: string;
  model: string;
  request: string | null;
  response: string | null;
  status: number;
  createdAt: bigint;
}

function mapConfigRow(row: {
  id: number;
  type: string;
  model: string;
  enabled: boolean;
  updatedAt: bigint;
}): WebhookConfigRow {
  return { ...row };
}

function mapRecordRow(row: {
  id: number;
  type: string;
  model: string;
  request: string | null;
  response: string | null;
  status: number;
  createdAt: bigint;
}): WebhookRecordRow {
  return { ...row };
}

export class WebhookRepository {
  constructor(private readonly db: DatabaseClient) {}

  async findConfigByType(type: string): Promise<WebhookConfigRow | null> {
    const row = await this.db.webhookConfig.findUnique({ where: { type } });
    return row ? mapConfigRow(row) : null;
  }

  async listConfigs(): Promise<WebhookConfigRow[]> {
    const rows = await this.db.webhookConfig.findMany();
    return rows.map(mapConfigRow);
  }

  async upsertConfig(type: string, patch: { model?: string; enabled?: boolean }): Promise<void> {
    const now = BigInt(Date.now());
    const existing = await this.findConfigByType(type);
    if (existing) {
      await this.db.webhookConfig.update({
        where: { id: existing.id },
        data: { ...patch, updatedAt: now },
      });
    } else {
      await this.db.webhookConfig.create({
        data: {
          type,
          model: patch.model ?? 'text',
          enabled: patch.enabled ?? true,
          updatedAt: now,
        },
      });
    }
  }

  async createRecord(params: {
    type: string;
    model?: string;
    request?: string | null;
    response?: string | null;
    status?: number;
  }): Promise<WebhookRecordRow> {
    const row = await this.db.webhookRecord.create({
      data: {
        type: params.type,
        model: params.model ?? '',
        request: params.request ?? null,
        response: params.response ?? null,
        status: params.status ?? 200,
        createdAt: BigInt(Date.now()),
      },
    });
    return mapRecordRow(row);
  }

  async listRecords(params: { type?: string; take?: number }): Promise<WebhookRecordRow[]> {
    const rows = await this.db.webhookRecord.findMany({
      where: params.type ? { type: params.type } : {},
      orderBy: { createdAt: 'desc' },
      take: params.take ?? 200,
    });
    return rows.map(mapRecordRow);
  }

  async deleteRecords(type?: string): Promise<{ count: number }> {
    const result = await this.db.webhookRecord.deleteMany({
      where: type ? { type } : {},
    });
    return { count: result.count };
  }
}
