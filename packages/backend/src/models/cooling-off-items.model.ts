import type { CoolingOffStatus, RecordId } from '@bt/shared/types';
import { CURRENCY_CODE_MAX_LENGTH } from '@common/lib/currency-code-columns';
import { IdColumn } from '@common/types/id-column';
import { Money } from '@common/types/money';
import { MoneyField } from '@common/types/money-column';
import Users from '@models/users.model';
import { Column, DataType, ForeignKey, Model, Table } from 'sequelize-typescript';

@Table({
  tableName: 'CoolingOffItems',
  timestamps: true,
  freezeTableName: true,
})
export default class CoolingOffItems extends Model {
  @Column(IdColumn())
  declare id: RecordId;

  @ForeignKey(() => Users)
  @Column({ type: DataType.INTEGER, allowNull: false })
  userId!: number;

  @Column({ type: DataType.STRING(200), allowNull: false })
  name!: string;

  @MoneyField()
  declare amount: Money;

  @Column({ type: DataType.STRING(CURRENCY_CODE_MAX_LENGTH), allowNull: false })
  currencyCode!: string;

  @Column({ type: DataType.INTEGER, allowNull: false, defaultValue: 48 })
  waitHours!: number;

  @Column({ type: DataType.DATE, allowNull: false })
  unlockAt!: Date;

  @Column({ type: DataType.STRING(20), allowNull: false, defaultValue: 'waiting' })
  status!: CoolingOffStatus;

  @Column({ type: DataType.TEXT, allowNull: true })
  note!: string | null;

  @Column({ type: DataType.DATE, allowNull: true })
  resolvedAt!: Date | null;
}
