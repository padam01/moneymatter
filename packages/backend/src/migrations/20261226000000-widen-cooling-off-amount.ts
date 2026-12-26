import { DataTypes, QueryInterface } from 'sequelize';

module.exports = {
  up: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.changeColumn(
        'CoolingOffItems',
        'amount',
        {
          type: DataTypes.DECIMAL(36, 18),
          allowNull: false,
        },
        { transaction },
      );
    });
  },

  down: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.changeColumn(
        'CoolingOffItems',
        'amount',
        {
          type: DataTypes.DECIMAL(19, 4),
          allowNull: false,
        },
        { transaction },
      );
    });
  },
};
