import { DataTypes, QueryInterface } from 'sequelize';

/**
 * Receipt line-item tracking:
 * - `Products`: canonical product groups owned by a user
 * - `ProductAliases`: raw receipt names mapped to a canonical product (and optional brand)
 * - `ReceiptItems`: individual line items extracted from a transaction's receipt
 * - `TransactionAttachments`: tracks whether line items have already been extracted
 */
module.exports = {
  up: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.createTable(
        'Products',
        {
          id: {
            type: DataTypes.UUID,
            primaryKey: true,
            allowNull: false,
          },
          userId: {
            type: DataTypes.INTEGER,
            allowNull: false,
            references: { model: 'Users', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          name: {
            type: DataTypes.STRING(200),
            allowNull: false,
          },
          normalizedName: {
            type: DataTypes.STRING(200),
            allowNull: false,
          },
          defaultUnit: {
            type: DataTypes.STRING(32),
            allowNull: true,
          },
          categoryId: {
            type: DataTypes.UUID,
            allowNull: true,
            references: { model: 'Categories', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'SET NULL',
          },
          createdAt: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
          updatedAt: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
        },
        { transaction },
      );

      await queryInterface.addIndex('Products', ['userId'], { transaction });
      await queryInterface.addIndex('Products', ['userId', 'normalizedName'], {
        unique: true,
        name: 'products_user_normalized_name_unique',
        transaction,
      });

      await queryInterface.createTable(
        'ProductAliases',
        {
          id: {
            type: DataTypes.UUID,
            primaryKey: true,
            allowNull: false,
          },
          userId: {
            type: DataTypes.INTEGER,
            allowNull: false,
            references: { model: 'Users', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          productId: {
            type: DataTypes.UUID,
            allowNull: false,
            references: { model: 'Products', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          payeeId: {
            type: DataTypes.UUID,
            allowNull: true,
            references: { model: 'Payees', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'SET NULL',
          },
          rawName: {
            type: DataTypes.STRING(500),
            allowNull: false,
          },
          normalizedName: {
            type: DataTypes.STRING(500),
            allowNull: false,
          },
          brand: {
            type: DataTypes.STRING(120),
            allowNull: true,
          },
          normalizedBrand: {
            type: DataTypes.STRING(120),
            allowNull: true,
          },
          createdAt: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
        },
        { transaction },
      );

      await queryInterface.addIndex('ProductAliases', ['productId'], { transaction });
      await queryInterface.addIndex('ProductAliases', ['userId', 'normalizedName'], { transaction });

      await queryInterface.createTable(
        'ReceiptItems',
        {
          id: {
            type: DataTypes.UUID,
            primaryKey: true,
            allowNull: false,
          },
          userId: {
            type: DataTypes.INTEGER,
            allowNull: false,
            references: { model: 'Users', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          transactionId: {
            type: DataTypes.UUID,
            allowNull: false,
            references: { model: 'Transactions', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          attachmentId: {
            type: DataTypes.UUID,
            allowNull: true,
            references: { model: 'TransactionAttachments', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'SET NULL',
          },
          productId: {
            type: DataTypes.UUID,
            allowNull: true,
            references: { model: 'Products', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'SET NULL',
          },
          rawName: {
            type: DataTypes.STRING(500),
            allowNull: false,
          },
          brand: {
            type: DataTypes.STRING(120),
            allowNull: true,
          },
          normalizedBrand: {
            type: DataTypes.STRING(120),
            allowNull: true,
          },
          quantity: {
            type: DataTypes.DECIMAL(18, 6),
            allowNull: false,
          },
          unit: {
            type: DataTypes.STRING(32),
            allowNull: true,
          },
          normalizedQuantity: {
            type: DataTypes.DECIMAL(18, 6),
            allowNull: true,
          },
          unitPrice: {
            type: DataTypes.DECIMAL(36, 18),
            allowNull: false,
          },
          totalPrice: {
            type: DataTypes.DECIMAL(36, 18),
            allowNull: false,
          },
          position: {
            type: DataTypes.INTEGER,
            allowNull: false,
            defaultValue: 0,
          },
          createdAt: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
          updatedAt: {
            type: DataTypes.DATE,
            allowNull: false,
            defaultValue: DataTypes.NOW,
          },
        },
        { transaction },
      );

      await queryInterface.addIndex('ReceiptItems', ['transactionId'], { transaction });
      await queryInterface.addIndex('ReceiptItems', ['userId', 'productId'], { transaction });
      await queryInterface.addIndex('ReceiptItems', ['userId', 'normalizedBrand'], { transaction });
      await queryInterface.addIndex('ReceiptItems', ['attachmentId'], { transaction });

      await queryInterface.addColumn(
        'TransactionAttachments',
        'itemsExtractionStatus',
        { type: DataTypes.STRING(24), allowNull: true },
        { transaction },
      );
      await queryInterface.addColumn(
        'TransactionAttachments',
        'itemsExtractedAt',
        { type: DataTypes.DATE, allowNull: true },
        { transaction },
      );
    });
  },

  down: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.removeColumn('TransactionAttachments', 'itemsExtractedAt', { transaction });
      await queryInterface.removeColumn('TransactionAttachments', 'itemsExtractionStatus', { transaction });
      await queryInterface.dropTable('ReceiptItems', { transaction });
      await queryInterface.dropTable('ProductAliases', { transaction });
      await queryInterface.dropTable('Products', { transaction });
    });
  },
};