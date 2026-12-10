import { listUnprocessedAttachments } from '@services/receipt-items/products.service';

import { defineTool } from '../define-tool';

export const listUnprocessedReceiptAttachmentsTool = defineTool({
  name: 'list_unprocessed_receipt_attachments',
  toolset: 'receipt-items',
  access: 'read',
  description: 'List receipt attachments whose line items have not been extracted yet or failed extraction.',
  run: ({ userId }) => listUnprocessedAttachments({ userId }),
});
