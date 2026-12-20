import { DataTypes, QueryInterface } from 'sequelize';

module.exports = {
  up: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.addColumn(
        'ProductAliases',
        'defaultPackageSize',
        {
          type: DataTypes.DECIMAL(18, 4),
          allowNull: true,
        },
        { transaction },
      );

      await queryInterface.addColumn(
        'ProductAliases',
        'defaultPackageUnit',
        {
          type: DataTypes.STRING(32),
          allowNull: true,
        },
        { transaction },
      );
    });
  },

  down: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.removeColumn('ProductAliases', 'defaultPackageUnit', { transaction });
      await queryInterface.removeColumn('ProductAliases', 'defaultPackageSize', { transaction });
    });
  },
};
