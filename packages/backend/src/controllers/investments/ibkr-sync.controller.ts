import { recordId } from '@common/lib/zod/custom-types';
import { createController } from '@controllers/helpers/controller-factory';
import {
  deleteIbkrSyncConnection,
  getIbkrSyncConnection,
  syncIbkrPortfolio,
  upsertIbkrSyncConnection,
} from '@services/investments/ibkr/sync-ibkr-portfolio.service';
import { z } from 'zod';

const portfolioIdParams = z.object({
  id: recordId(),
});

export const getIbkrSyncController = createController(
  z.object({ params: portfolioIdParams }),
  async ({ user, params }) => {
    const connection = await getIbkrSyncConnection({ userId: user.id, portfolioId: params.id });
    return { data: connection };
  },
);

export const upsertIbkrSyncController = createController(
  z.object({
    params: portfolioIdParams,
    body: z.object({
      queryId: z.string().trim().min(1).max(64),
      flexToken: z.string().trim().min(1).max(512).optional(),
      autoSyncEnabled: z.boolean().optional(),
    }),
  }),
  async ({ user, params, body }) => {
    const connection = await upsertIbkrSyncConnection({
      userId: user.id,
      portfolioId: params.id,
      payload: body,
    });
    return { data: connection };
  },
);

export const deleteIbkrSyncController = createController(
  z.object({ params: portfolioIdParams }),
  async ({ user, params }) => {
    await deleteIbkrSyncConnection({ userId: user.id, portfolioId: params.id });
    return { data: { deleted: true } };
  },
);

export const runIbkrSyncController = createController(
  z.object({ params: portfolioIdParams }),
  async ({ user, params }) => {
    const result = await syncIbkrPortfolio({ userId: user.id, portfolioId: params.id });
    return { data: result };
  },
  { inBackground: true },
);
