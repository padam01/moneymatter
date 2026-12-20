import { type RecordId } from '@bt/shared/types';
import { IdColumn } from '@common/types/id-column';
import { BelongsTo, Column, DataType, ForeignKey, Index, Model, Table } from 'sequelize-typescript';

import Accounts from './accounts.model';
import Users from './users.model';

@Table({
  timestamps: true,
  tableName: 'TransactionWebhooks',
  freezeTableName: true,
})
export default class TransactionWebhooks extends Model {
  @Column(IdColumn())
  declare id: RecordId;

  @ForeignKey(() => Users)
  @Index
  @Column({ type: DataType.INTEGER, allowNull: false })
  userId!: number;

  @Column({ type: DataType.STRING(120), allowNull: false, defaultValue: 'Apple Pay / iOS Shortcut' })
  name!: string;

  @Index({ unique: true })
  @Column({ type: DataType.STRING(64), allowNull: false })
  tokenHash!: string;

  @Column({ type: DataType.STRING(16), allowNull: false })
  tokenPrefix!: string;

  @ForeignKey(() => Accounts)
  @Column({ type: DataType.UUID, allowNull: true })
  defaultAccountId!: RecordId | null;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: true })
  isEnabled!: boolean;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: true })
  saveAsPlannedOnSynced!: boolean;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: true })
  allowSummaryRead!: boolean;

  @Column({ type: DataType.JSONB, allowNull: true })
  summaryFields!: string[] | null;

  @Column({ type: DataType.DATE, allowNull: true })
  lastTriggeredAt!: Date | null;

  @Column({ type: DataType.STRING(32), allowNull: true })
  lastStatus!: string | null;

  @Column({ type: DataType.STRING(500), allowNull: true })
  lastPayloadSummary!: string | null;

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;

  @BelongsTo(() => Users)
  user?: Users;

  @BelongsTo(() => Accounts)
  defaultAccount?: Accounts | null;
}
