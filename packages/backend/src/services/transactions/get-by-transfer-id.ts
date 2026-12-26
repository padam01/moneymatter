import { ValidationError } from '@js/errors';
import { findTransactions } from '@models/transactions-query';
import * as Transactions from '@models/transactions.model';
import { getAccessibleAccountIdsForUser } from '@services/sharing/auth/get-accessible-account-ids.service';
import { Op } from 'sequelize';

import { withTransaction } from '../common/with-transaction';

export const MAX_TRANSFER_IDS = 100;

/**
 * Returns both legs of a transfer that the caller can see. Visibility is scoped by
 * account access (owned + per-resource shares + household shares) rather than by who
 * authored each row — the inviter and the recipient have different `userId`s on the
 * `Transactions` row but should each see the full pair on a shared account.
 */
export const getTransactionsByTransferId = withTransaction(
  async ({ transferId, userId }: { transferId: string; userId: number }) => {
    const accessibleAccountIds = await getAccessibleAccountIdsForUser({ userId });
    return Transactions.getTransactionsByTransferId({
      transferId,
      accountIds: accessibleAccountIds,
      include: Transactions.fullTransactionIncludes(),
    });
  },
);

/**
 * Batch variant of `getTransactionsByTransferId` to prevent N+1 requests when rendering
 * transaction lists containing multiple transfers.
 */
export const getTransactionsByTransferIds = withTransaction(
  async ({ transferIds, userId }: { transferIds: string[]; userId: number }) => {
    const uniqueIds = [...new Set(transferIds.map((id) => id.trim()).filter(Boolean))];
    if (uniqueIds.length === 0) return [];
    if (uniqueIds.length > MAX_TRANSFER_IDS) {
      throw new ValidationError({
        message: `Cannot fetch more than ${MAX_TRANSFER_IDS} transfer groups at once`,
      });
    }

    const accessibleAccountIds = await getAccessibleAccountIdsForUser({ userId });
    if (accessibleAccountIds.length === 0) return [];

    return findTransactions({
      planned: 'include',
      access: 'unscoped-internal',
      balanceAdjustments: 'include',
      completeness: 'all',
      where: {
        transferId: { [Op.in]: uniqueIds },
        accountId: { [Op.in]: accessibleAccountIds },
      },
      include: Transactions.fullTransactionIncludes(),
    });
  },
);
