import { DataTypes, QueryInterface } from 'sequelize';

module.exports = {
  up: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.createTable(
        'PendingEmailReceipts',
        {
          id: {
            type: DataTypes.UUID,
            allowNull: false,
            primaryKey: true,
            defaultValue: DataTypes.UUIDV4,
          },
          userId: {
            type: DataTypes.INTEGER,
            allowNull: false,
            references: { model: 'Users', key: 'id' },
            onDelete: 'CASCADE',
          },
          webhookId: {
            type: DataTypes.UUID,
            allowNull: true,
            references: { model: 'TransactionWebhooks', key: 'id' },
            onDelete: 'SET NULL',
          },
          status: {
            type: DataTypes.STRING(16),
            allowNull: false,
            defaultValue: 'pending',
          },
          externalReference: {
            type: DataTypes.STRING(128),
            allowNull: false,
          },
          filename: {
            type: DataTypes.STRING(255),
            allowNull: false,
          },
          mimeType: {
            type: DataTypes.STRING(100),
            allowNull: false,
          },
          size: {
            type: DataTypes.INTEGER,
            allowNull: false,
          },
          storageKey: {
            type: DataTypes.STRING(255),
            allowNull: true,
          },
          subject: {
            type: DataTypes.STRING(500),
            allowNull: true,
          },
          sender: {
            type: DataTypes.STRING(300),
            allowNull: true,
          },
          emailDate: {
            type: DataTypes.DATE,
            allowNull: false,
          },
          parsedAmount: {
            type: DataTypes.DECIMAL(18, 4),
            allowNull: true,
          },
          parsedCurrencyCode: {
            type: DataTypes.STRING(16),
            allowNull: true,
          },
          attachedTransactionId: {
            type: DataTypes.UUID,
            allowNull: true,
            references: { model: 'Transactions', key: 'id' },
            onDelete: 'SET NULL',
          },
          attachedAttachmentId: {
            type: DataTypes.UUID,
            allowNull: true,
          },
          processedAt: {
            type: DataTypes.DATE,
            allowNull: true,
          },
          createdAt: {
            type: DataTypes.DATE,
            allowNull: false,
          },
          updatedAt: {
            type: DataTypes.DATE,
            allowNull: false,
          },
        },
        { transaction },
      );

      await queryInterface.addIndex('PendingEmailReceipts', ['userId', 'externalReference'], {
        unique: true,
        name: 'pending_email_receipts_user_ext_ref_uq',
        transaction,
      });

      await queryInterface.addIndex('PendingEmailReceipts', ['userId', 'status', 'emailDate'], {
        name: 'pending_email_receipts_user_status_date_idx',
        transaction,
      });
    });
  },

  down: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.dropTable('PendingEmailReceipts', { transaction });
    });
  },
};
