import { type RecordId } from '@bt/shared/types';
import { IdColumn } from '@common/types/id-column';
import { BelongsTo, Column, DataType, ForeignKey, Index, Model, Table } from 'sequelize-typescript';

import PortfolioSyncConnections from './portfolio-sync-connections.model';
import Portfolios from './portfolios.model';

@Table({
  timestamps: true,
  tableName: 'PortfolioSyncEntries',
})
export default class PortfolioSyncEntries extends Model {
  @Column(IdColumn())
  declare id: RecordId;

  @ForeignKey(() => PortfolioSyncConnections)
  @Index('portfolio_sync_entries_connection_external_key_unique')
  @Column({ type: DataType.UUID, allowNull: false })
  connectionId!: RecordId;

  @ForeignKey(() => Portfolios)
  @Column({ type: DataType.UUID, allowNull: false })
  portfolioId!: RecordId;

  @Index('portfolio_sync_entries_connection_external_key_unique')
  @Column({ type: DataType.STRING(255), allowNull: false })
  externalKey!: string;

  @Column({ type: DataType.STRING(32), allowNull: false })
  entryKind!: string;

  @Column({ type: DataType.UUID, allowNull: true })
  targetId!: RecordId | null;

  @Column({ type: DataType.DATE, allowNull: false })
  syncedAt!: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare createdAt: Date;

  @Column({ type: DataType.DATE, allowNull: false })
  declare updatedAt: Date;

  @BelongsTo(() => PortfolioSyncConnections)
  connection?: PortfolioSyncConnections;

  @BelongsTo(() => Portfolios)
  portfolio?: Portfolios;
}
