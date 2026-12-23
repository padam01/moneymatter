import { api } from '@/api/_api';
import type {
  CoolingOffItemModel,
  CoolingOffListResponse,
  CreateCoolingOffPayload,
  ResolveCoolingOffPayload,
} from '@bt/shared/types';

export const listCoolingOffItems = async (): Promise<CoolingOffListResponse> => {
  return api.get('/cooling-off');
};

export const createCoolingOffItem = async (
  payload: CreateCoolingOffPayload,
): Promise<CoolingOffItemModel> => {
  return api.post('/cooling-off', payload);
};

export const resolveCoolingOffItem = async ({
  id,
  status,
}: ResolveCoolingOffPayload & { id: string }): Promise<CoolingOffItemModel> => {
  return api.patch(`/cooling-off/${id}`, { status });
};

export const deleteCoolingOffItem = async ({ id }: { id: string }): Promise<void> => {
  await api.delete(`/cooling-off/${id}`);
};
