import { ASSET_CLASS, SECURITY_PROVIDER, SECURITY_TYPE } from '@bt/shared/types/investments';
import { Money } from '@common/types/money';
import Holdings from '@models/investments/holdings.model';
import Securities from '@models/investments/securities.model';
import { addSecurityFromSearch } from '@services/investments/securities/add-from-search.service';
import { searchSecurities } from '@services/investments/securities/search.service';
import { Op } from 'sequelize';

interface IbkrSecurityHint {
  symbol: string;
  description: string | null;
  isin: string | null;
  cusip: string | null;
  assetCategory: string;
  listingExchange: string | null;
  currency: string;
}

function mapAssetClass(assetCategory: string): ASSET_CLASS {
  switch (assetCategory.toUpperCase()) {
    case 'CRYPTO':
      return ASSET_CLASS.crypto;
    case 'BOND':
      return ASSET_CLASS.bond;
    case 'OPT':
    case 'FOP':
      return ASSET_CLASS.option;
    case 'FUND':
      return ASSET_CLASS.mutual_fund;
    default:
      return ASSET_CLASS.stock;
  }
}

function mapSecurityType(assetCategory: string): SECURITY_TYPE | null {
  switch (assetCategory.toUpperCase()) {
    case 'STK':
      return SECURITY_TYPE.stock;
    case 'ETF':
      return SECURITY_TYPE.etf;
    case 'BOND':
      return SECURITY_TYPE.bond;
    case 'FUND':
      return SECURITY_TYPE.mutual_fund;
    case 'CRYPTO':
      return SECURITY_TYPE.crypto;
    case 'OPT':
    case 'FOP':
      return SECURITY_TYPE.option;
    default:
      return null;
  }
}

function mapListingExchangeToYahooSuffix(listingExchange: string | null): string | null {
  if (!listingExchange) return null;
  switch (listingExchange.toUpperCase()) {
    case 'IBIS':
    case 'IBIS2':
    case 'GETTEX':
    case 'TGATE':
    case 'FWB':
      return '.DE';
    case 'AEB':
      return '.AS';
    case 'LSE':
    case 'LSEETF':
      return '.L';
    case 'SBF':
      return '.PA';
    case 'BVME':
      return '.MI';
    case 'SWX':
    case 'EBS':
      return '.SW';
    case 'TSE':
      return '.TO';
    case 'ASX':
      return '.AX';
    default:
      return null;
  }
}

/**
 * Resolves an IBKR Flex security to a stored `Securities` row (matching by ISIN, CUSIP, or symbol
 * + currency, falling back to Yahoo search or creating a provider record) and ensures a `Holdings`
 * row exists for the target portfolio.
 */
export async function resolveIbkrSecurityAndHolding({
  userId,
  portfolioId,
  hint,
}: {
  userId: number;
  portfolioId: string;
  hint: IbkrSecurityHint;
}): Promise<{ security: Securities; holding: Holdings }> {
  const currencyCode = hint.currency.toUpperCase();
  let security: Securities | null = null;

  if (hint.isin) {
    security = await Securities.findOne({
      where: { isin: hint.isin, currencyCode },
      order: [['createdAt', 'ASC']],
    });
  }

  if (!security && hint.cusip) {
    security = await Securities.findOne({
      where: { cusip: hint.cusip, currencyCode },
      order: [['createdAt', 'ASC']],
    });
  }

  if (!security) {
    security = await Securities.findOne({
      where: {
        currencyCode,
        [Op.or]: [{ symbol: hint.symbol }, { providerSymbol: hint.symbol }],
      },
      order: [['createdAt', 'ASC']],
    });
  }

  // Try searching Yahoo Finance: prefer exchange-qualified ticker (e.g. VWCE.DE for IBIS2), then ISIN, then symbol.
  if (!security) {
    const yahooSuffix = mapListingExchangeToYahooSuffix(hint.listingExchange);
    const qualifiedSymbol = yahooSuffix ? `${hint.symbol}${yahooSuffix}` : null;
    const queries = [qualifiedSymbol, hint.isin, hint.symbol].filter((q): q is string => Boolean(q));

    for (const query of queries) {
      try {
        const results = await searchSecurities({ query, userId });
        const exactMatch =
          (qualifiedSymbol
            ? results.find(
                (r) => r.symbol.toUpperCase() === qualifiedSymbol.toUpperCase() && r.currencyCode === currencyCode,
              )
            : undefined) ??
          results.find((r) => hint.isin && r.isin === hint.isin && r.currencyCode === currencyCode) ??
          results.find((r) => r.symbol.toUpperCase() === hint.symbol.toUpperCase() && r.currencyCode === currencyCode) ??
          results.find((r) => r.currencyCode === currencyCode);

        if (exactMatch) {
          const added = await addSecurityFromSearch({ searchResult: exactMatch, skipPriceFetch: false });
          security = added.security;
          if (hint.isin && !security.isin) {
            security.isin = hint.isin;
            await security.save();
          }
          if (hint.cusip && !security.cusip) {
            security.cusip = hint.cusip;
            await security.save();
          }
          break;
        }
      } catch {
        // Try next query or fall back to direct security row creation below.
      }
    }
  }

  if (!security) {
    security = await Securities.create({
      name: hint.description || hint.symbol,
      symbol: hint.symbol,
      providerSymbol: hint.symbol,
      isin: hint.isin,
      cusip: hint.cusip,
      currencyCode,
      providerName: SECURITY_PROVIDER.yahoo,
      assetClass: mapAssetClass(hint.assetCategory),
      securityType: mapSecurityType(hint.assetCategory),
      exchangeAcronym: hint.listingExchange,
      isBrokerageCash: false,
    });
  }

  const [holding] = await Holdings.findOrCreate({
    where: { portfolioId, securityId: security.id },
    defaults: {
      portfolioId,
      securityId: security.id,
      quantity: Money.fromDecimal('0'),
      costBasis: Money.fromDecimal('0'),
      refCostBasis: Money.fromDecimal('0'),
      currencyCode: security.currencyCode,
      excluded: false,
    },
  });

  return { security, holding };
}
