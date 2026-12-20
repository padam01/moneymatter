import { type RecordId } from '@bt/shared/types';
import { IdColumn } from '@common/types/id-column';
import { BelongsTo, Column, DataType, ForeignKey, Model, Table } from 'sequelize-typescript';

import Payees from './payees.model';
import Products from './products.model';
import Users from './users.model';

@Table({
  tableName: 'ProductAliases',
  timestamps: true,
  updatedAt: false,
  freezeTableName: true,
  indexes: [{ fields: ['productId'] }, { fields: ['userId', 'normalizedName'] }],
})
export default class ProductAliases extends Model {
  @Column(IdColumn())
  declare id: RecordId;

  @ForeignKey(() => Users)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  declare userId: number;

  @ForeignKey(() => Products)
  @Column({
    type: DataType.UUID,
    allowNull: false,
  })
  declare productId: RecordId;

  @ForeignKey(() => Payees)
  @Column({
    type: DataType.UUID,
    allowNull: true,
  })
  declare payeeId: RecordId | null;

  @Column({
    type: DataType.STRING(500),
    allowNull: false,
  })
  declare rawName: string;

  @Column({
    type: DataType.STRING(500),
    allowNull: false,
  })
  declare normalizedName: string;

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
    type: DataType.DECIMAL(18, 4),
    allowNull: true,
    get(this: ProductAliases): number | null {
      const raw = this.getDataValue('defaultPackageSize');
      return raw == null ? null : Number(raw);
    },
  })
  declare defaultPackageSize: number | null;

  @Column({
    type: DataType.STRING(32),
    allowNull: true,
  })
  declare defaultPackageUnit: string | null;

  declare createdAt: Date;

  @BelongsTo(() => Users)
  declare user: Users;

  @BelongsTo(() => Products)
  declare product: Products;

  @BelongsTo(() => Payees)
  declare payee: Payees | null;
}