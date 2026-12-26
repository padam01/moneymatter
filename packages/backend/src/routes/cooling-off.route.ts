import * as coolingOffController from '@controllers/cooling-off.controller';
import { authenticateSession } from '@middlewares/better-auth';
import { checkBaseCurrencyLock } from '@middlewares/check-base-currency-lock';
import { Router } from 'express';

const router = Router({});

router.use(authenticateSession);

router.get('/', coolingOffController.listCoolingOffItems);
router.post('/', checkBaseCurrencyLock, coolingOffController.createCoolingOffItem);
router.patch('/:id', checkBaseCurrencyLock, coolingOffController.resolveCoolingOffItem);
router.delete('/:id', checkBaseCurrencyLock, coolingOffController.deleteCoolingOffItem);

export default router;
