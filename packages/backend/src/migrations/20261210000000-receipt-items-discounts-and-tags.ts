import { DataTypes, QueryInterface } from 'sequelize';

/**
 * Adds receipt item shelf/discount tracking columns (`originalUnitPrice`, `originalTotalPrice`,
 * `discountAmount`) and the `ProductTags` join table linking product groups to user tags.
 */
module.exports = {
  up: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.addColumn(
        'ReceiptItems',
        'originalUnitPrice',
        { type: DataTypes.DECIMAL(36, 18), allowNull: true },
        { transaction },
      );
      await queryInterface.addColumn(
        'ReceiptItems',
        'originalTotalPrice',
        { type: DataTypes.DECIMAL(36, 18), allowNull: true },
        { transaction },
      );
      await queryInterface.addColumn(
        'ReceiptItems',
        'discountAmount',
        { type: DataTypes.DECIMAL(36, 18), allowNull: true },
        { transaction },
      );

      await queryInterface.createTable(
        'ProductTags',
        {
          productId: {
            type: DataTypes.UUID,
            primaryKey: true,
            allowNull: false,
            references: { model: 'Products', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          tagId: {
            type: DataTypes.UUID,
            primaryKey: true,
            allowNull: false,
            references: { model: 'Tags', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
        },
        { transaction },
      );

      await queryInterface.addIndex('ProductTags', ['tagId'], { transaction });
    });
  },

  down: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.dropTable('ProductTags', { transaction });
      await queryInterface.removeColumn('ReceiptItems', 'discountAmount', { transaction });
      await queryInterface.removeColumn('ReceiptItems', 'originalTotalPrice', { transaction });
      await queryInterface.removeColumn('ReceiptItems', 'originalUnitPrice', { transaction });
    });
  },
};
