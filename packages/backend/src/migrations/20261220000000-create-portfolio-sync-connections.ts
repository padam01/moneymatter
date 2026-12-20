import { DataTypes, QueryInterface } from 'sequelize';

module.exports = {
  up: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.createTable(
        'PortfolioSyncConnections',
        {
          id: {
            type: DataTypes.UUID,
            defaultValue: DataTypes.UUIDV4,
            primaryKey: true,
          },
          portfolioId: {
            type: DataTypes.UUID,
            allowNull: false,
            unique: true,
            references: { model: 'Portfolios', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          userId: {
            type: DataTypes.INTEGER,
            allowNull: false,
            references: { model: 'Users', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          provider: {
            type: DataTypes.STRING(32),
            allowNull: false,
            defaultValue: 'ibkr_flex',
          },
          queryId: {
            type: DataTypes.STRING(64),
            allowNull: false,
          },
          flexTokenEncrypted: {
            type: DataTypes.TEXT,
            allowNull: false,
          },
          autoSyncEnabled: {
            type: DataTypes.BOOLEAN,
            allowNull: false,
            defaultValue: true,
          },
          lastSyncAt: {
            type: DataTypes.DATE,
            allowNull: true,
          },
          lastSyncStatus: {
            type: DataTypes.STRING(32),
            allowNull: true,
          },
          lastSyncError: {
            type: DataTypes.TEXT,
            allowNull: true,
          },
          lastSyncSummary: {
            type: DataTypes.JSONB,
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

      await queryInterface.createTable(
        'PortfolioSyncEntries',
        {
          id: {
            type: DataTypes.UUID,
            defaultValue: DataTypes.UUIDV4,
            primaryKey: true,
          },
          connectionId: {
            type: DataTypes.UUID,
            allowNull: false,
            references: { model: 'PortfolioSyncConnections', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          portfolioId: {
            type: DataTypes.UUID,
            allowNull: false,
            references: { model: 'Portfolios', key: 'id' },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          externalKey: {
            type: DataTypes.STRING(255),
            allowNull: false,
          },
          entryKind: {
            type: DataTypes.STRING(32),
            allowNull: false,
          },
          targetId: {
            type: DataTypes.UUID,
            allowNull: true,
          },
          syncedAt: {
            type: DataTypes.DATE,
            allowNull: false,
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

      await queryInterface.addIndex('PortfolioSyncEntries', ['connectionId', 'externalKey'], {
        unique: true,
        name: 'portfolio_sync_entries_connection_external_key_unique',
        transaction,
      });

      await queryInterface.addIndex('PortfolioSyncConnections', ['userId'], {
        name: 'portfolio_sync_connections_user_id_idx',
        transaction,
      });
    });
  },

  down: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.dropTable('PortfolioSyncEntries', { transaction });
      await queryInterface.dropTable('PortfolioSyncConnections', { transaction });
    });
  },
};
