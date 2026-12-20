import { api } from '@/api/_api';
import type {
  CreateTransactionWebhookPayload,
  CreateTransactionWebhookResponse,
  TransactionWebhookInfo,
  UpdateTransactionWebhookPayload,
} from '@bt/shared/types';

export const listTransactionWebhooks = async (): Promise<TransactionWebhookInfo[]> => {
  return api.get('/webhooks/ingest-configs');
};

export const createTransactionWebhook = async (
  payload: CreateTransactionWebhookPayload,
): Promise<CreateTransactionWebhookResponse> => {
  return api.post('/webhooks/ingest-configs', payload);
};

export const updateTransactionWebhook = async ({
  id,
  payload,
}: {
  id: string;
  payload: UpdateTransactionWebhookPayload;
}): Promise<TransactionWebhookInfo> => {
  return api.patch(`/webhooks/ingest-configs/${id}`, payload);
};

export const rotateTransactionWebhookToken = async ({ id }: { id: string }): Promise<CreateTransactionWebhookResponse> => {
  return api.post(`/webhooks/ingest-configs/${id}/rotate-token`);
};

export const deleteTransactionWebhook = async ({ id }: { id: string }): Promise<{ deleted: boolean }> => {
  return api.delete(`/webhooks/ingest-configs/${id}`);
};
