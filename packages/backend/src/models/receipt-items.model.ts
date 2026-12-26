import { type BaseProductUnit, type RecordId } from '@bt/shared/types';
import { IdColumn } from '@common/types/id-column';
import { Money } from '@common/types/money';
import { MoneyField } from '@common/types/money-column';
import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from 'sequelize-typescript';

import Products from './products.model';
import TransactionAttachments from './transaction-attachments.model';
import Transactions from './transactions.model';
import Users from './users.model';

@Table({
  tableName: 'ReceiptItems',
  timestamps: true,
  freezeTableName: true,
  indexes: [
    { fields: ['transactionId'] },
    { fields: ['userId', 'productId'] },
    { fields: ['userId', 'normalizedBrand'] },
    { fields: ['attachmentId'] },
  ],
})
export default class ReceiptItems extends Model {
  @Column(IdColumn())
  declare id: RecordId;

  @ForeignKey(() => Users)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  declare userId: number;

  @ForeignKey(() => Transactions)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  declare transactionId: RecordId;

  @ForeignKey(() => TransactionAttachments)
  @Column({
    type: DataType.UUID,
    allowNull: true,
  })
  declare attachmentId: RecordId | null;

  @ForeignKey(() => Products)
  @Column({
    type: DataType.UUID,
    allowNull: true,
  })
  declare productId: RecordId | null;

  @Column({
    type: DataType.STRING(500),
    allowNull: false,
  })
  declare rawName: string;

  @Column({
    type: DataType.STRING(120),
    allowNull: true,
  })
  declare brand: string | null;

  @Column({
    type: DataType.STRING(120),
    allowNull: true,
  })
  declare normalizedBrand: string | null;

  @Column({
    type: DataType.DECIMAL(18, 6),
    allowNull: false,
    get(this: ReceiptItems): number {
      const raw = this.getDataValue('quantity');
      return raw == null ? 0 : Number(raw);
    },
  })
  declare quantity: number;

  @Column({
    type: DataType.STRING(32),
    allowNull: true,
  })
  declare unit: string | null;

  @Column({
    type: DataType.DECIMAL(18, 6),
    allowNull: true,
    get(this: ReceiptItems): number | null {
      const raw = this.getDataValue('normalizedQuantity');
      return raw == null ? null : Number(raw);
    },
  })
  declare normalizedQuantity: number | null;

  @Column({
    type: DataType.STRING(16),
    allowNull: true,
  })
  declare normalizedUnit: BaseProductUnit | null;

  @MoneyField()
  declare unitPrice: Money;

  @MoneyField()
  declare totalPrice: Money;

  @MoneyField({ allowNull: true })
  declare originalUnitPrice: Money | null;

  @MoneyField({ allowNull: true })
  declare originalTotalPrice: Money | null;

  @MoneyField({ allowNull: true })
  declare discountAmount: Money | null;

  @Column({
    type: DataType.INTEGER,
    allowNull: false,
    defaultValue: 0,
  })
  declare position: number;

  @BelongsTo(() => Users)
  declare user: Users;

  @BelongsTo(() => Transactions)
  declare transaction: Transactions;

  @BelongsTo(() => TransactionAttachments)
  declare attachment: TransactionAttachments | null;

  @BelongsTo(() => Products)
  declare product: Products | null;
}
