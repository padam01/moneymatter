import { DataTypes, QueryInterface } from 'sequelize';

module.exports = {
  up: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.addColumn(
        'TransactionWebhooks',
        'allowSummaryRead',
        {
          type: DataTypes.BOOLEAN,
          allowNull: false,
          defaultValue: true,
        },
        { transaction },
      );

      await queryInterface.addColumn(
        'TransactionWebhooks',
        'summaryFields',
        {
          type: DataTypes.JSONB,
          allowNull: true,
        },
        { transaction },
      );
    });
  },

  down: async (queryInterface: QueryInterface): Promise<void> => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.removeColumn('TransactionWebhooks', 'summaryFields', { transaction });
      await queryInterface.removeColumn('TransactionWebhooks', 'allowSummaryRead', { transaction });
    });
  },
};
