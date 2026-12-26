import * as statsController from '@controllers/stats.controller';
import { authenticateSession } from '@middlewares/better-auth';
import { checkBaseCurrencyLock } from '@middlewares/check-base-currency-lock';
import { geoMapGeocodeRateLimit } from '@middlewares/rate-limit';
import { Router } from 'express';

const router = Router({});

router.use(authenticateSession);

router.get('/balance-history', statsController.getBalanceHistory);
router.get('/total-balance', statsController.getTotalBalance);
router.get('/expenses-amount-for-period', statsController.getExpensesAmountForPeriod);
router.get('/spendings-by-categories', statsController.getSpendingsByCategories);
router.get('/spendings-by-categories/monthly', statsController.getMonthlySpendingsByCategories);
router.get('/combined-balance-history', statsController.getCombinedBalanceHistory);
router.get('/cash-flow', statsController.getCashFlow);
router.get('/net-worth-drivers', statsController.getNetWorthDrivers);
router.get('/net-worth-history', statsController.getNetWorthHistory);
router.get('/investment-contributions', statsController.getInvestmentContributions);
router.get('/venture-contributions', statsController.getVentureContributions);
router.get('/loan-principal-out-of-spending', statsController.getLoanPrincipalOutOfSpending);
router.get('/pivot', statsController.getPivotReport);
router.get('/cumulative', statsController.getCumulativeData);
router.get('/earliest-transaction-date', statsController.getEarliestTransactionDate);
router.get('/wrapped', statsController.getWrapped);
router.get('/data-quality', statsController.getDataQuality);
router.post('/simulator', statsController.runSimulator);
router.get('/behavior', statsController.getBehavior);
router.get('/geo-map', statsController.getGeoMap);
router.get('/geo-map/geocode', geoMapGeocodeRateLimit, statsController.geocodeGeoMap);
router.patch('/geo-map/payee/:payeeId', checkBaseCurrencyLock, statsController.updateGeoPayeeLocation);
router.patch('/geo-map/transaction/:txId', checkBaseCurrencyLock, statsController.updateGeoTransactionLocation);

export default router;
