import {
  brandItemsController,
  extractAttachmentItemsController,
  listBrandsController,
  listProductsController,
  listTransactionReceiptItemsController,
  listUnprocessedAttachmentsController,
  mergeBrandsController,
  mergeProductsController,
  productDetailsController,
  receiptItemsAnalyticsController,
  renameBrandController,
  saveTransactionReceiptItemsController,
  updateProductController,
} from '@controllers/receipt-items.controller';
import { authenticateSession } from '@middlewares/better-auth';
import { Router } from 'express';

const router = Router({});

router.get('/transactions/:transactionId/items', authenticateSession, listTransactionReceiptItemsController);
router.put('/transactions/:transactionId/items', authenticateSession, saveTransactionReceiptItemsController);
router.post('/attachments/:attachmentId/extract-items', authenticateSession, extractAttachmentItemsController);

router.get('/attachments/unprocessed', authenticateSession, listUnprocessedAttachmentsController);
router.get('/products', authenticateSession, listProductsController);
router.post('/products/merge', authenticateSession, mergeProductsController);
router.get('/products/:productId/details', authenticateSession, productDetailsController);
router.patch('/products/:productId', authenticateSession, updateProductController);

router.get('/brands', authenticateSession, listBrandsController);
router.patch('/brands', authenticateSession, renameBrandController);
router.post('/brands/merge', authenticateSession, mergeBrandsController);
router.get('/brands/:normalizedBrand/items', authenticateSession, brandItemsController);

router.get('/analytics', authenticateSession, receiptItemsAnalyticsController);

export default router;
