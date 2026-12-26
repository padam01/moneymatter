import { DataTypes, QueryInterface } from 'sequelize';

module.exports = {
  up: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.createTable(
        'CoolingOffItems',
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
            onDelete: 'CASCADE',
          },
          name: {
            type: DataTypes.STRING(200),
            allowNull: false,
          },
          amount: {
            type: DataTypes.DECIMAL(19, 4),
            allowNull: false,
          },
          currencyCode: {
            type: DataTypes.STRING(16),
            allowNull: false,
          },
          waitHours: {
            type: DataTypes.INTEGER,
            allowNull: false,
            defaultValue: 48,
          },
          unlockAt: {
            type: DataTypes.DATE,
            allowNull: false,
          },
          status: {
            type: DataTypes.STRING(20),
            allowNull: false,
            defaultValue: 'waiting',
          },
          note: {
            type: DataTypes.TEXT,
            allowNull: true,
          },
          resolvedAt: {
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

      await queryInterface.addIndex('CoolingOffItems', ['userId', 'status'], { transaction });
    });
  },

  down: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.dropTable('CoolingOffItems', { transaction });
    });
  },
};
