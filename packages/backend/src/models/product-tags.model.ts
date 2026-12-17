import { type RecordId } from '@bt/shared/types';
import Tags from '@models/tags.model';
import { Column, DataType, ForeignKey, Model, Table } from 'sequelize-typescript';

import Products from './products.model';

@Table({ tableName: 'ProductTags', timestamps: false, freezeTableName: true })
export default class ProductTags extends Model {
  @ForeignKey(() => Products)
  @Column({ primaryKey: true, allowNull: false, type: DataType.UUID })
  declare productId: RecordId;

  @ForeignKey(() => Tags)
  @Column({ primaryKey: true, allowNull: false, type: DataType.UUID })
  declare tagId: RecordId;
}
