import { DataTypes, QueryInterface } from 'sequelize';

module.exports = {
  up: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.createTable(
        'TransactionWebhooks',
        {
          id: {
            type: DataTypes.UUID,
            defaultValue: DataTypes.UUIDV4,
            primaryKey: true,
          },
          userId: {
            type: DataTypes.INTEGER,
            allowNull: false,
            references: { model: 'Users', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          name: {
            type: DataTypes.STRING(120),
            allowNull: false,
            defaultValue: 'Apple Pay / iOS Shortcut',
          },
          tokenHash: {
            type: DataTypes.STRING(64),
            allowNull: false,
            unique: true,
          },
          tokenPrefix: {
            type: DataTypes.STRING(16),
            allowNull: false,
          },
          defaultAccountId: {
            type: DataTypes.UUID,
            allowNull: true,
            references: { model: 'Accounts', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'SET NULL',
          },
          isEnabled: {
            type: DataTypes.BOOLEAN,
            allowNull: false,
            defaultValue: true,
          },
          saveAsPlannedOnSynced: {
            type: DataTypes.BOOLEAN,
            allowNull: false,
            defaultValue: true,
          },
          lastTriggeredAt: {
            type: DataTypes.DATE,
            allowNull: true,
          },
          lastStatus: {
            type: DataTypes.STRING(32),
            allowNull: true,
          },
          lastPayloadSummary: {
            type: DataTypes.STRING(500),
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

      await queryInterface.addIndex('TransactionWebhooks', ['userId'], {
        name: 'transaction_webhooks_user_id_idx',
        transaction,
      });
    });
  },

  down: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.dropTable('TransactionWebhooks');
  },
};
