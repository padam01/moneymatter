import { type RecordId } from '@bt/shared/types';
import { IdColumn } from '@common/types/id-column';
import { BelongsTo, BelongsToMany, Column, DataType, ForeignKey, HasMany, Model, Table } from 'sequelize-typescript';

import Categories from './categories.model';
import ProductAliases from './product-aliases.model';
import ProductTags from './product-tags.model';
import ReceiptItems from './receipt-items.model';
import Tags from './tags.model';
import Users from './users.model';

@Table({
  tableName: 'Products',
  timestamps: true,
  freezeTableName: true,
  indexes: [
    { fields: ['userId'] },
    { fields: ['userId', 'normalizedName'], unique: true, name: 'products_user_normalized_name_unique' },
  ],
})
export default class Products extends Model {
  @Column(IdColumn())
  declare id: RecordId;

  @ForeignKey(() => Users)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  declare userId: number;

  @Column({
    type: DataType.STRING(200),
    allowNull: false,
  })
  declare name: string;

  @Column({
    type: DataType.STRING(200),
    allowNull: false,
  })
  declare normalizedName: string;

  @Column({
    type: DataType.STRING(32),
    allowNull: true,
  })
  declare defaultUnit: string | null;

  @ForeignKey(() => Categories)
  @Column({
    type: DataType.UUID,
    allowNull: true,
  })
  declare categoryId: RecordId | null;

  @Column({
    type: DataType.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  })
  declare excludeFromPriceAnalytics: boolean;

  @BelongsTo(() => Users)
  declare user: Users;

  @BelongsTo(() => Categories)
  declare category: Categories | null;

  @HasMany(() => ProductAliases)
  declare aliases: ProductAliases[];

  @HasMany(() => ReceiptItems)
  declare receiptItems: ReceiptItems[];

  @BelongsToMany(() => Tags, {
    through: () => ProductTags,
    foreignKey: 'productId',
    otherKey: 'tagId',
    as: 'tags',
  })
  declare tags?: Tags[];
}
