import { logger } from '@js/utils';
import PortfolioSyncConnections from '@models/investments/portfolio-sync-connections.model';
import Portfolios from '@models/investments/portfolios.model';
import { isBaseCurrencyChangeLocked } from '@services/currencies/base-currency-lock';
import { syncIbkrPortfolio } from '@services/investments/ibkr/sync-ibkr-portfolio.service';

import { createScheduledSync } from './lib/create-scheduled-sync';

export const runIbkrPortfolioSync = async () => {
  const connections = await PortfolioSyncConnections.findAll({
    where: { provider: 'ibkr_flex', autoSyncEnabled: true },
    include: [{ model: Portfolios, required: true, attributes: [] }],
    order: [['createdAt', 'ASC']],
  });

  let synced = 0;
  let skipped = 0;
  let failed = 0;

  for (const conn of connections) {
    try {
      if (await isBaseCurrencyChangeLocked({ userId: conn.userId })) {
        skipped++;
        continue;
      }

      await syncIbkrPortfolio({ userId: conn.userId, portfolioId: conn.portfolioId });
      synced++;
    } catch (error) {
      failed++;
      logger.error({
        message: `[IBKR Portfolio Sync] Failed for portfolio ${conn.portfolioId} (user ${conn.userId})`,
        error: error as Error,
      });
    }
  }

  return { total: connections.length, synced, skipped, failed };
};

export const ibkrPortfolioSyncCron = createScheduledSync({
  name: 'ibkr portfolio sync',
  cronExpression: '0 7 * * *',
  timeZone: 'UTC',
  scheduleDescription: 'runs daily at 07:00 UTC for auto-sync IBKR portfolios',
  errorCode: 'IBKR_PORTFOLIO_SYNC_CRON',
  run: () => runIbkrPortfolioSync(),
});
