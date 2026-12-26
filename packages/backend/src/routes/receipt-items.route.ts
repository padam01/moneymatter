import {
  attachPendingEmailReceiptController,
  brandItemsController,
  deleteProductAliasController,
  deleteProductController,
  dismissAllPendingEmailReceiptsController,
  dismissPendingEmailReceiptController,
  extractAttachmentItemsController,
  getPendingEmailReceiptFileController,
  listBrandsController,
  listPendingEmailReceiptsController,
  listProductsController,
  listTransactionReceiptItemsController,
  listUnprocessedAttachmentsController,
  mergeBrandsController,
  mergeProductsController,
  productDetailsController,
  receiptItemsAnalyticsController,
  renameBrandController,
  saveTransactionReceiptItemsController,
  searchEmailInboxTransactionsController,
  seedReceiptCategoriesController,
  syncAllTransactionsCategoriesController,
  syncTransactionCategoriesController,
  updateProductController,
  updateReceiptItemController,
} from '@controllers/receipt-items.controller';
import { authenticateSession } from '@middlewares/better-auth';
import { checkBaseCurrencyLock } from '@middlewares/check-base-currency-lock';
import { receiptItemExtractionRateLimit } from '@middlewares/rate-limit';
import { Router } from 'express';

const router = Router({});

router.get('/transactions/:transactionId/items', authenticateSession, listTransactionReceiptItemsController);
router.put(
  '/transactions/:transactionId/items',
  authenticateSession,
  checkBaseCurrencyLock,
  saveTransactionReceiptItemsController,
);
router.post(
  '/transactions/:transactionId/sync-categories',
  authenticateSession,
  checkBaseCurrencyLock,
  syncTransactionCategoriesController,
);
router.post(
  '/transactions/sync-all-categories',
  authenticateSession,
  checkBaseCurrencyLock,
  syncAllTransactionsCategoriesController,
);
router.post(
  '/categories/seed-receipt-presets',
  authenticateSession,
  checkBaseCurrencyLock,
  seedReceiptCategoriesController,
);
router.post(
  '/attachments/:attachmentId/extract-items',
  authenticateSession,
  checkBaseCurrencyLock,
  receiptItemExtractionRateLimit,
  extractAttachmentItemsController,
);

router.get('/attachments/unprocessed', authenticateSession, listUnprocessedAttachmentsController);
router.get('/products', authenticateSession, listProductsController);
router.post('/products/merge', authenticateSession, checkBaseCurrencyLock, mergeProductsController);
router.get('/products/:productId/details', authenticateSession, productDetailsController);
router.patch('/products/:productId', authenticateSession, checkBaseCurrencyLock, updateProductController);
router.delete('/products/:productId', authenticateSession, checkBaseCurrencyLock, deleteProductController);

router.delete('/aliases/:aliasId', authenticateSession, checkBaseCurrencyLock, deleteProductAliasController);
router.patch('/items/:itemId', authenticateSession, checkBaseCurrencyLock, updateReceiptItemController);

router.get('/brands', authenticateSession, listBrandsController);
router.patch('/brands', authenticateSession, checkBaseCurrencyLock, renameBrandController);
router.post('/brands/merge', authenticateSession, checkBaseCurrencyLock, mergeBrandsController);
router.get('/brands/:normalizedBrand/items', authenticateSession, brandItemsController);

router.get('/analytics', authenticateSession, receiptItemsAnalyticsController);

router.get('/email-inbox', authenticateSession, listPendingEmailReceiptsController);
router.get('/email-inbox/transactions', authenticateSession, searchEmailInboxTransactionsController);
router.post(
  '/email-inbox/dismiss-all',
  authenticateSession,
  checkBaseCurrencyLock,
  dismissAllPendingEmailReceiptsController,
);
router.get('/email-inbox/:id/file', authenticateSession, getPendingEmailReceiptFileController);
router.post('/email-inbox/:id/attach', authenticateSession, checkBaseCurrencyLock, attachPendingEmailReceiptController);
router.post('/email-inbox/:id/dismiss', authenticateSession, checkBaseCurrencyLock, dismissPendingEmailReceiptController);

export default router;
