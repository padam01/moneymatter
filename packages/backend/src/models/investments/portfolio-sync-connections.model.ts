import { type IbkrSyncSummary, type RecordId } from '@bt/shared/types';
import { IdColumn } from '@common/types/id-column';
import { BelongsTo, Column, DataType, ForeignKey, Index, Model, Table } from 'sequelize-typescript';

import Users from '../users.model';
import Portfolios from './portfolios.model';

@Table({
  timestamps: true,
  tableName: 'PortfolioSyncConnections',
})
export default class PortfolioSyncConnections extends Model {
  @Column(IdColumn())
  declare id: RecordId;

  @ForeignKey(() => Portfolios)
  @Index({ unique: true })
  @Column({ type: DataType.UUID, allowNull: false })
  portfolioId!: RecordId;

  @ForeignKey(() => Users)
  @Index
  @Column({ type: DataType.INTEGER, allowNull: false })
  userId!: number;

  @Column({ type: DataType.STRING(32), allowNull: false, defaultValue: 'ibkr_flex' })
  provider!: string;

  @Column({ type: DataType.STRING(64), allowNull: false })
  queryId!: string;

  @Column({ type: DataType.TEXT, allowNull: false })
  flexTokenEncrypted!: string;

  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: true })
  autoSyncEnabled!: boolean;

  @Column({ type: DataType.DATE, allowNull: true })
  lastSyncAt!: Date | null;

  @Column({ type: DataType.STRING(32), allowNull: true })
  lastSyncStatus!: 'success' | 'error' | null;

  @Column({ type: DataType.TEXT, allowNull: true })
  lastSyncError!: string | null;

  @Column({ type: DataType.JSONB, allowNull: true })
  lastSyncSummary!: IbkrSyncSummary | null;

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;

  @BelongsTo(() => Portfolios)
  portfolio?: Portfolios;

  @BelongsTo(() => Users)
  user?: Users;
}
