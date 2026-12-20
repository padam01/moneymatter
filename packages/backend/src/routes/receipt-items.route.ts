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
import { Router } from 'express';

const router = Router({});

router.get('/transactions/:transactionId/items', authenticateSession, listTransactionReceiptItemsController);
router.put('/transactions/:transactionId/items', authenticateSession, saveTransactionReceiptItemsController);
router.post('/transactions/:transactionId/sync-categories', authenticateSession, syncTransactionCategoriesController);
router.post('/transactions/sync-all-categories', authenticateSession, syncAllTransactionsCategoriesController);
router.post('/categories/seed-receipt-presets', authenticateSession, seedReceiptCategoriesController);
router.post(
  '/transactions/:transactionId/sync-categories',
  authenticateSession,
  syncTransactionCategoriesController,
);
router.post('/transactions/sync-all-categories', authenticateSession, syncAllTransactionsCategoriesController);
router.post('/categories/seed-receipt-presets', authenticateSession, seedReceiptCategoriesController);
router.post('/attachments/:attachmentId/extract-items', authenticateSession, extractAttachmentItemsController);

router.get('/attachments/unprocessed', authenticateSession, listUnprocessedAttachmentsController);
router.get('/products', authenticateSession, listProductsController);
router.post('/products/merge', authenticateSession, mergeProductsController);
router.get('/products/:productId/details', authenticateSession, productDetailsController);
router.patch('/products/:productId', authenticateSession, updateProductController);
router.delete('/products/:productId', authenticateSession, deleteProductController);

router.delete('/aliases/:aliasId', authenticateSession, deleteProductAliasController);
router.patch('/items/:itemId', authenticateSession, updateReceiptItemController);

router.get('/brands', authenticateSession, listBrandsController);
router.patch('/brands', authenticateSession, renameBrandController);
router.post('/brands/merge', authenticateSession, mergeBrandsController);
router.get('/brands/:normalizedBrand/items', authenticateSession, brandItemsController);

router.get('/analytics', authenticateSession, receiptItemsAnalyticsController);

router.get('/email-inbox', authenticateSession, listPendingEmailReceiptsController);
router.get('/email-inbox/transactions', authenticateSession, searchEmailInboxTransactionsController);
router.post('/email-inbox/dismiss-all', authenticateSession, dismissAllPendingEmailReceiptsController);
router.get('/email-inbox/:id/file', authenticateSession, getPendingEmailReceiptFileController);
router.post('/email-inbox/:id/attach', authenticateSession, attachPendingEmailReceiptController);
router.post('/email-inbox/:id/dismiss', authenticateSession, dismissPendingEmailReceiptController);

export default router;
