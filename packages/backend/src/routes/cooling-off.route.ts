import * as coolingOffController from '@controllers/cooling-off.controller';
import { authenticateSession } from '@middlewares/better-auth';
import { Router } from 'express';

const router = Router({});

router.use(authenticateSession);

router.get('/', coolingOffController.listCoolingOffItems);
router.post('/', coolingOffController.createCoolingOffItem);
router.patch('/:id', coolingOffController.resolveCoolingOffItem);
router.delete('/:id', coolingOffController.deleteCoolingOffItem);

export default router;
