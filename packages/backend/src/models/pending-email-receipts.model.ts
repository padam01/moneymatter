import {
  ATTACHMENT_MIME_TYPES,
  EMAIL_RECEIPT_STATUSES,
  type AttachmentMimeType,
  type EmailReceiptStatus,
  type RecordId,
} from '@bt/shared/types';
import { IdColumn } from '@common/types/id-column';
import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from 'sequelize-typescript';

import TransactionWebhooks from './transaction-webhooks.model';
import Transactions from './transactions.model';
import Users from './users.model';

@Table({
  tableName: 'PendingEmailReceipts',
  timestamps: true,
  freezeTableName: true,
  indexes: [
    { unique: true, fields: ['userId', 'externalReference'], name: 'pending_email_receipts_user_ext_ref_uq' },
    { fields: ['userId', 'status', 'emailDate'], name: 'pending_email_receipts_user_status_date_idx' },
  ],
})
export default class PendingEmailReceipts extends Model {
  @Column(IdColumn())
  declare id: RecordId;

  @ForeignKey(() => Users)
  @Column({ type: DataType.INTEGER, allowNull: false })
  declare userId: number;

  @ForeignKey(() => TransactionWebhooks)
  @Column({ type: DataType.UUID, allowNull: true })
  declare webhookId: RecordId | null;

  @Column({
    type: DataType.STRING(16),
    allowNull: false,
    defaultValue: 'pending',
    validate: { isIn: [[...EMAIL_RECEIPT_STATUSES]] },
  })
  declare status: EmailReceiptStatus;

  @Column({ type: DataType.STRING(128), allowNull: false })
  declare externalReference: string;

  @Column({ type: DataType.STRING(255), allowNull: false })
  declare filename: string;

  @Column({
    type: DataType.STRING(100),
    allowNull: false,
    validate: { isIn: [[...ATTACHMENT_MIME_TYPES]] },
  })
  declare mimeType: AttachmentMimeType;

  @Column({ type: DataType.INTEGER, allowNull: false })
  declare size: number;

  /** Separate `email-inbox/<userId>/<id>` key so the attachment orphan sweep never deletes inbox files. */
  @Column({ type: DataType.STRING(255), allowNull: true })
  declare storageKey: string | null;

  @Column({ type: DataType.STRING(500), allowNull: true })
  declare subject: string | null;

  @Column({ type: DataType.STRING(300), allowNull: true })
  declare sender: string | null;

  @Column({ type: DataType.DATE, allowNull: false })
  declare emailDate: Date;

  @Column({ type: DataType.DECIMAL(18, 4), allowNull: true })
  declare parsedAmount: string | number | null;

  @Column({ type: DataType.STRING(16), allowNull: true })
  declare parsedCurrencyCode: string | null;

  @ForeignKey(() => Transactions)
  @Column({ type: DataType.UUID, allowNull: true })
  declare attachedTransactionId: RecordId | null;

  @Column({ type: DataType.UUID, allowNull: true })
  declare attachedAttachmentId: RecordId | null;

  @Column({ type: DataType.DATE, allowNull: true })
  declare processedAt: Date | null;

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;

  @BelongsTo(() => Users)
  declare user?: Users;

  @BelongsTo(() => TransactionWebhooks)
  declare webhook?: TransactionWebhooks | null;

  @BelongsTo(() => Transactions)
  declare attachedTransaction?: Transactions | null;
}
