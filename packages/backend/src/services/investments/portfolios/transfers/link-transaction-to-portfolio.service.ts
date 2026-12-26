import { type RecordId, TRANSACTION_TRANSFER_NATURE, TRANSACTION_TYPES } from '@bt/shared/types';
import { findOrThrowNotFound } from '@common/utils/find-or-throw-not-found';
import { t } from '@i18n/index';
import { ValidationError } from '@js/errors';
import Currencies from '@models/currencies.model';
import PortfolioTransfers from '@models/investments/portfolio-transfers.model';
import Portfolios from '@models/investments/portfolios.model';
import * as Transactions from '@models/transactions.model';
import { assertNotValuation } from '@services/accounts/valuation-row';
import { withTransaction } from '@services/common/with-transaction';
import { updatePortfolioBalance } from '@services/investments/portfolios/balances';
import { assertNotInPayment } from '@services/transactions/payment-legs';
import { format } from 'date-fns';

import {
  computeRestampForExistingTransaction,
  findCurrencyOrThrow,
  findPortfolioOrThrow,
  negateAmount,
} from './transfer-validations';

interface LinkTransactionToPortfolioParams {
  userId: number;
  transactionId: string;
  portfolioId: string;
  affectsCash?: boolean;
  existingTransferId?: string;
}

const DISALLOWED_TRANSFER_NATURES = [
  TRANSACTION_TRANSFER_NATURE.common_transfer,
  TRANSACTION_TRANSFER_NATURE.transfer_to_portfolio,
  TRANSACTION_TRANSFER_NATURE.transfer_to_venture,
];

const linkTransactionToPortfolioImpl = async ({
  userId,
  transactionId,
  portfolioId,
  affectsCash = true,
  existingTransferId,
}: LinkTransactionToPortfolioParams) => {
  const tx = await findOrThrowNotFound({
    query: Transactions.getTransactionById({ id: transactionId, userId }),
    message: t({ key: 'transactions.notFound' }),
  });

  assertNotValuation({ transaction: tx });

  if (tx.isPlanned) {
    throw new ValidationError({
      message: 'Planned transactions cannot be linked to a portfolio transfer.',
    });
  }

  if (DISALLOWED_TRANSFER_NATURES.includes(tx.transferNature)) {
    throw new ValidationError({
      message: t({ key: 'investments.transactionAlreadyTransfer' }),
    });
  }

  const existingLink = await PortfolioTransfers.findOne({
    where: { transactionId },
  });

  if (existingLink) {
    throw new ValidationError({
      message: t({ key: 'investments.transactionAlreadyLinkedToPortfolio' }),
    });
  }

  await assertNotInPayment({ transactionIds: [transactionId] });
  await findPortfolioOrThrow({ portfolioId, userId, role: 'generic' });
  await findCurrencyOrThrow({ currencyCode: tx.currencyCode });

  const amount = tx.amount.toDecimalString(10);
  const date = format(tx.time, 'yyyy-MM-dd');
  const currencyCode = tx.currencyCode;

  const { refCurrencyCode, refAmount } = await computeRestampForExistingTransaction({ tx, userId });

  // expense → money flows from account to portfolio (portfolio balance UP)
  // income → money flows from portfolio to account (portfolio balance DOWN)
  const isExpense = tx.transactionType === TRANSACTION_TYPES.expense;
  const originalTransactionState = {
    transferNature: tx.transferNature,
    transferId: tx.transferId,
    categoryId: tx.categoryId,
    amount: tx.amount.toNumber(),
    refAmount: tx.refAmount.toNumber(),
    accountId: tx.accountId,
    transactionType: tx.transactionType,
    paymentType: tx.paymentType,
    currencyCode: tx.currencyCode,
    time: tx.time,
    note: tx.note,
    linkedAssetId: tx.linkedAssetId,
    excludeFromAssetTotals: tx.excludeFromAssetTotals,
  };

  if (existingTransferId) {
    const existingTransfer = await findOrThrowNotFound({
      query: PortfolioTransfers.findOne({ where: { id: existingTransferId, userId } }),
      message: t({ key: 'investments.portfolioTransferNotFound' }),
    });

    if (existingTransfer.transactionId !== null) {
      throw new ValidationError({
        message: t({ key: 'investments.transactionAlreadyLinkedToPortfolio' }),
      });
    }

    if (existingTransfer.toCurrencyCode !== null || existingTransfer.isAdjustment) {
      throw new ValidationError({
        message: t({ key: 'investments.portfolioTransferNotFound' }),
      });
    }

    const matchesPortfolio = isExpense
      ? existingTransfer.fromPortfolioId === null && existingTransfer.toPortfolioId === portfolioId
      : existingTransfer.toPortfolioId === null && existingTransfer.fromPortfolioId === portfolioId;
    if (!matchesPortfolio) {
      throw new ValidationError({
        message: t({ key: 'investments.portfolioTransferNotFound' }),
      });
    }

    if (
      tx.currencyCode !== existingTransfer.currencyCode ||
      !tx.amount.abs().equals(existingTransfer.amount.abs())
    ) {
      throw new ValidationError({
        message: 'Linked transfer currency and amount must match the transaction.',
      });
    }

    existingTransfer.transactionId = transactionId as RecordId;
    existingTransfer.fromAccountId = isExpense ? tx.accountId : null;
    existingTransfer.toAccountId = isExpense ? null : tx.accountId;
    existingTransfer.metaData = {
      ...(existingTransfer.metaData ?? {}),
      linkedToExistingTransfer: true,
      originalTransactionState,
    };
    await existingTransfer.save();

    await Transactions.updateTransactionById({
      id: transactionId,
      userId,
      transferNature: TRANSACTION_TRANSFER_NATURE.transfer_to_portfolio,
      refCurrencyCode,
      refAmount,
    });

    return existingTransfer.reload({
      include: [
        { model: Portfolios, as: 'fromPortfolio' },
        { model: Portfolios, as: 'toPortfolio' },
        { model: Currencies, as: 'currency' },
      ],
    });
  }

  const transfer = await PortfolioTransfers.create({
    userId,
    fromAccountId: isExpense ? tx.accountId : null,
    toPortfolioId: isExpense ? portfolioId : null,
    fromPortfolioId: isExpense ? null : portfolioId,
    toAccountId: isExpense ? null : tx.accountId,
    amount,
    refAmount,
    currencyCode,
    date,
    transactionId,
    affectsCash,
    metaData: {
      originalTransactionState,
    },
  });

  await Transactions.updateTransactionById({
    id: transactionId,
    userId,
    transferNature: TRANSACTION_TRANSFER_NATURE.transfer_to_portfolio,
    refCurrencyCode,
    refAmount,
  });

  if (affectsCash) {
    const delta = isExpense ? amount : negateAmount({ amount });

    await updatePortfolioBalance({
      userId,
      portfolioId,
      currencyCode,
      availableCashDelta: delta,
      totalCashDelta: delta,
    });
  }

  return transfer.reload({
    include: [
      { model: Portfolios, as: 'fromPortfolio' },
      { model: Portfolios, as: 'toPortfolio' },
      { model: Currencies, as: 'currency' },
    ],
  });
};

export const linkTransactionToPortfolio = withTransaction(linkTransactionToPortfolioImpl);
