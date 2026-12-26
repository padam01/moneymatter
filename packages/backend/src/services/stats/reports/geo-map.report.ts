import {
  type GeoCityCluster,
  type GeoMapPeriod,
  type GeoMapResponse,
  type GeoPayeeReviewRow,
  type GeoPinPoint,
  type GeoPresetCity,
  type GeoTxReviewRow,
  RESOURCE_TYPES,
  SHARE_PERMISSIONS,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import { toZonedDateString } from '@common/utils/date';
import { NotFoundError } from '@js/errors';
import Accounts from '@models/accounts.model';
import Payees from '@models/payees.model';
import ResourceShares from '@models/resource-shares.model';
import { updateTransactions } from '@models/transactions-query';
import { getBaseCurrency } from '@models/users-currencies.model';
import { canUserAccessResource } from '@services/sharing/auth/can-user-access-resource.service';
import { statsTransactions } from '@services/stats/stats-transactions';
import { getWritableTransactionById } from '@services/transactions/get-by-id';
import { subMonths } from 'date-fns';
import { Op, Sequelize } from 'sequelize';

interface CityRule extends GeoPresetCity {
  keywords: string[];
}

export const CITY_RULES: CityRule[] = [
  { name: 'Szombathely', latitude: 47.2307, longitude: 16.6218, keywords: ['szombathely', 'savaria', 'szimt'] },
  { name: 'Varaždin', latitude: 46.3044, longitude: 16.3378, keywords: ['varasd', 'varazdin', 'varaždin'] },
  { name: 'Vasvár', latitude: 47.0493, longitude: 16.7985, keywords: ['vasvar', 'vasvár', 'hegyhat', 'hegyhát'] },
  { name: 'Pácsony', latitude: 47.0189, longitude: 16.8622, keywords: ['pacsony', 'pácsony'] },
  { name: 'Sopron', latitude: 47.6817, longitude: 16.5845, keywords: ['sopron', 'lackner', 'erhardt'] },
  { name: 'Győr', latitude: 47.6875, longitude: 17.6504, keywords: ['gyor', 'győr', 'gyor var'] },
  { name: 'Zalaegerszeg', latitude: 46.8417, longitude: 16.8416, keywords: ['zalaegerszeg'] },
  { name: 'Kaposvár', latitude: 46.3594, longitude: 17.7968, keywords: ['kaposvar', 'kaposvár'] },
  { name: 'Budapest', latitude: 47.4979, longitude: 19.0402, keywords: ['budapest', 'budapestgo', 'elte', 'keleti', 'deli pu', 'nyugati'] },
  { name: 'Sümeg', latitude: 46.9767, longitude: 17.2833, keywords: ['sumeg', 'sümeg'] },
  { name: 'Körmend', latitude: 47.0111, longitude: 16.6056, keywords: ['kormend', 'körmend'] },
  { name: 'Sárvár', latitude: 47.2537, longitude: 16.9353, keywords: ['sarvar', 'sárvár'] },
  { name: 'Érd', latitude: 47.3782, longitude: 18.9219, keywords: ['erd ', 'érd'] },
  { name: 'Székesfehérvár', latitude: 47.186, longitude: 18.4221, keywords: ['szekesfehervar', 'székesfehérvár'] },
  { name: 'Veszprém', latitude: 47.0933, longitude: 17.9115, keywords: ['veszprem', 'veszprém'] },
  { name: 'Pécs', latitude: 46.0727, longitude: 18.2323, keywords: ['pecs ', 'pécs'] },
  { name: 'Szeged', latitude: 46.253, longitude: 20.1414, keywords: ['szeged'] },
  { name: 'Debrecen', latitude: 47.5316, longitude: 21.6273, keywords: ['debrecen'] },
  { name: 'Balaton', latitude: 46.885, longitude: 17.887, keywords: ['balaton', 'siofok', 'siófok', 'keszthely', 'fured', 'füred', 'tihany'] },
  { name: 'Fertő-tó', latitude: 47.6667, longitude: 16.75, keywords: ['ferto', 'fertő'] },
  { name: 'Wien', latitude: 48.2082, longitude: 16.3738, keywords: ['wien', 'vienna', 'oebb', 'prater', 'becsi'] },
  { name: 'Prague', latitude: 50.0755, longitude: 14.4378, keywords: ['prague', 'praha'] },
  { name: 'Bratislava', latitude: 48.1486, longitude: 17.1077, keywords: ['bratislava', 'obchodna'] },
  { name: 'Graz', latitude: 47.0707, longitude: 15.4395, keywords: ['graz'] },
];

const ONLINE_KEYWORDS = [
  'steam',
  'proton',
  'pebblehost',
  'aliexpress',
  'temu',
  'amazon',
  'amzn',
  'apple.com',
  'microsoft',
  'netflix',
  'spotify',
  'youtube',
  'openai',
  'chatgpt',
  'perplexity',
  'eneba',
  'kindle',
  '1password',
  'rackhost',
  'regiojet',
  'symbolab',
  'wolfram',
  'vast.ai',
  'gmoto',
  'oem-parts',
  'motozem',
  'holokolo',
  'quad lock',
  'ifixit',
  'anker',
  'voiz',
  'tixa',
  'netrisk',
  'hu-go',
  'bitpanda',
  'bet365',
  'skinport',
  'audible',
  'google',
  'meta',
  'f1 tv',
  'disney+',
  'strava',
  'etsy',
  'ebay',
  'alza',
  'emag',
  'bezvado',
  'onlyfans',
];

const round2 = (v: number): number => Math.round(v * 100) / 100;

const normalizeText = (raw: string): string =>
  raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const matchCityFromText = (text: string): CityRule | null => {
  const norm = normalizeText(text);
  for (const rule of CITY_RULES) {
    if (
      rule.keywords.some((kw) => {
        const nkw = normalizeText(kw).trim();
        const escaped = nkw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(norm);
      })
    ) {
      return rule;
    }
  }
  return null;
};

const isAutoOnlineText = (text: string): boolean => {
  const norm = normalizeText(text);
  return ONLINE_KEYWORDS.some((kw) => norm.includes(normalizeText(kw)));
};

const nearestPresetName = (lat: number, lng: number): string => {
  let bestName = `${lat.toFixed(2)}, ${lng.toFixed(2)}`;
  let bestDist = 0.08;
  for (const city of CITY_RULES) {
    const d = Math.hypot(city.latitude - lat, city.longitude - lng);
    if (d < bestDist) {
      bestDist = d;
      bestName = city.name;
    }
  }
  return bestName;
};

export const getGeoMapReport = async ({
  userId,
  period = '1y',
  timezone = 'UTC',
}: {
  userId: number;
  period?: GeoMapPeriod;
  timezone?: string;
}): Promise<GeoMapResponse> => {
  const now = new Date();
  const todayStr = toZonedDateString({ date: now, timezone });
  let fromStr: string | undefined;
  if (period === '3m') fromStr = toZonedDateString({ date: subMonths(now, 3), timezone });
  else if (period === '6m') fromStr = toZonedDateString({ date: subMonths(now, 6), timezone });
  else if (period === '1y') fromStr = toZonedDateString({ date: subMonths(now, 12), timezone });

  const [baseCurrency, txResult] = await Promise.all([
    getBaseCurrency({ userId }),
    statsTransactions({
      access: { accessibleTo: userId },
      planned: 'exclude',
      refunds: 'ignore',
      loanPrincipal: 'gross',
      transfers: 'exclude',
      window: { from: fromStr, to: todayStr, timezone },
      where: {
        transactionType: TRANSACTION_TYPES.expense,
      },
      attributes: ['id', 'time', 'refAmount', 'note', 'payeeId', 'location'],
      include: [
        { model: Payees, attributes: ['id', 'name', 'defaultLocation', 'isOnline'], required: false },
      ],
    }),
  ]);

  const clusterMap = new Map<
    string,
    {
      city: string;
      latitude: number;
      longitude: number;
      totalAmount: number;
      txCount: number;
      source: 'gps' | 'payee' | 'auto';
      payees: Map<string, { amount: number; count: number }>;
    }
  >();

  const payeeReviewMap = new Map<string, GeoPayeeReviewRow>();
  const txReviewList: GeoTxReviewRow[] = [];
  const pins: GeoPinPoint[] = [];

  let totalTxCount = 0;
  let mappedTxCount = 0;
  let totalAmount = 0;
  let mappedAmount = 0;
  let onlineTxCount = 0;
  let onlineAmount = 0;

  for (const tx of txResult.rows) {
    const amount = Math.abs(tx.refAmount.toNumber());
    if (amount <= 0) continue;

    totalTxCount += 1;
    totalAmount += amount;

    const payeeName = tx.payee?.name ?? 'Unknown store';
    const payeeLoc = tx.payee?.defaultLocation ?? null;
    const payeeOnline = Boolean(tx.payee?.isOnline);
    const txLoc = tx.location ?? null;

    let lat: number | null = null;
    let lng: number | null = null;
    let cityName: string | null = null;
    let source: 'gps' | 'payee' | 'auto' | null = null;
    let txIsOnline = false;

    if (txLoc && Number.isFinite(txLoc.latitude) && Number.isFinite(txLoc.longitude)) {
      lat = txLoc.latitude;
      lng = txLoc.longitude;
      cityName = nearestPresetName(lat, lng);
      source = 'gps';
    } else if (payeeOnline) {
      txIsOnline = true;
    } else if (payeeLoc && Number.isFinite(payeeLoc.latitude) && Number.isFinite(payeeLoc.longitude)) {
      lat = payeeLoc.latitude;
      lng = payeeLoc.longitude;
      cityName = nearestPresetName(lat, lng);
      source = 'payee';
    } else {
      const auto = matchCityFromText(`${payeeName} ${tx.note ?? ''}`);
      if (auto) {
        lat = auto.latitude;
        lng = auto.longitude;
        cityName = auto.name;
        source = 'auto';
      } else if (isAutoOnlineText(`${payeeName} ${tx.note ?? ''}`)) {
        txIsOnline = true;
      }
    }

    if (tx.payee) {
      const txNote = (tx.note ?? '').trim().slice(0, 80);
      const autoCity = !payeeOnline && !payeeLoc ? matchCityFromText(`${tx.payee.name} ${tx.note ?? ''}`) : null;
      const autoOnline =
        !payeeOnline && !payeeLoc && !autoCity && isAutoOnlineText(`${tx.payee.name} ${tx.note ?? ''}`);

      let row = payeeReviewMap.get(tx.payee.id);
      if (!row) {
        row = {
          payeeId: tx.payee.id,
          payeeName: tx.payee.name,
          txCount: 0,
          totalAmount: 0,
          source: payeeOnline
            ? 'online'
            : payeeLoc
              ? 'payee_saved'
              : autoCity
                ? 'auto_city'
                : autoOnline
                  ? 'auto_online'
                  : 'unmapped',
          cityLabel: payeeOnline || autoOnline
            ? 'Online'
            : payeeLoc
              ? nearestPresetName(payeeLoc.latitude, payeeLoc.longitude)
              : autoCity
                ? autoCity.name
                : null,
          latitude: payeeLoc?.latitude ?? autoCity?.latitude ?? null,
          longitude: payeeLoc?.longitude ?? autoCity?.longitude ?? null,
          sampleNote: txNote,
        };
        payeeReviewMap.set(tx.payee.id, row);
      } else {
        if (!row.sampleNote && txNote) {
          row.sampleNote = txNote;
        }
        if (row.source === 'unmapped') {
          if (autoCity) {
            row.source = 'auto_city';
            row.cityLabel = autoCity.name;
            row.latitude = autoCity.latitude;
            row.longitude = autoCity.longitude;
          } else if (autoOnline) {
            row.source = 'auto_online';
            row.cityLabel = 'Online';
          }
        }
      }
      row.txCount += 1;
      row.totalAmount = round2(row.totalAmount + amount);
    }

    if (txIsOnline) {
      onlineTxCount += 1;
      onlineAmount += amount;
    } else if (lat !== null && lng !== null && cityName && source) {
      mappedTxCount += 1;
      mappedAmount += amount;
      const isPresetCity = CITY_RULES.some((c) => c.name === cityName);
      const key = isPresetCity ? cityName : `${cityName}:${lat.toFixed(2)}:${lng.toFixed(2)}`;
      let cluster = clusterMap.get(key);
      if (!cluster) {
        cluster = {
          city: cityName,
          latitude: lat,
          longitude: lng,
          totalAmount: 0,
          txCount: 0,
          source,
          payees: new Map(),
        };
        clusterMap.set(key, cluster);
      }
      cluster.totalAmount += amount;
      cluster.txCount += 1;
      const pEntry = cluster.payees.get(payeeName) ?? { amount: 0, count: 0 };
      pEntry.amount += amount;
      pEntry.count += 1;
      cluster.payees.set(payeeName, pEntry);

      pins.push({
        txId: tx.id,
        date: toZonedDateString({ date: new Date(tx.time), timezone }),
        payeeName,
        note: (tx.note ?? '').trim().slice(0, 80),
        amount: round2(amount),
        latitude: lat,
        longitude: lng,
        source,
      });
    }

    const txSource: GeoTxReviewRow['source'] =
      source === 'gps'
        ? 'tx_gps'
        : txIsOnline
          ? payeeOnline
            ? 'online'
            : 'auto_online'
          : source === 'payee'
            ? 'payee_saved'
            : source === 'auto'
              ? 'auto_city'
              : 'unmapped';
    txReviewList.push({
      txId: tx.id,
      date: toZonedDateString({ date: new Date(tx.time), timezone }),
      payeeName,
      amount: round2(amount),
      note: (tx.note ?? '').trim().slice(0, 90),
      source: txSource,
      cityLabel: txIsOnline ? 'Online' : cityName,
      latitude: lat,
      longitude: lng,
    });
  }

  const clusters: GeoCityCluster[] = Array.from(clusterMap.entries())
    .map(([key, c]) => ({
      key,
      city: c.city,
      latitude: c.latitude,
      longitude: c.longitude,
      totalAmount: round2(c.totalAmount),
      txCount: c.txCount,
      payeesCount: c.payees.size,
      source: c.source,
      topPayees: Array.from(c.payees.entries())
        .sort((a, b) => b[1].amount - a[1].amount)
        .slice(0, 5)
        .map(([name, info]) => ({ name, amount: round2(info.amount), count: info.count })),
    }))
    .sort((a, b) => b.totalAmount - a.totalAmount);

  const payees = Array.from(payeeReviewMap.values()).sort((a, b) => b.totalAmount - a.totalAmount);

  return {
    currencyCode: baseCurrency?.currencyCode ?? 'EUR',
    period,
    mappedTxCount,
    totalTxCount,
    mappedAmount: round2(mappedAmount),
    totalAmount: round2(totalAmount),
    onlineTxCount,
    onlineAmount: round2(onlineAmount),
    clusters,
    pins,
    payees,
    transactions: txReviewList,
    presets: CITY_RULES.map(({ name, latitude, longitude }) => ({ name, latitude, longitude })),
  };
};

export const updateGeoTransactionLocationService = async ({
  userId,
  txId,
  latitude,
  longitude,
}: {
  userId: number;
  txId: string;
  latitude: number | null;
  longitude: number | null;
}) => {
  const { tx } = await getWritableTransactionById({ id: txId, userId });

  const location =
    latitude !== null && longitude !== null ? { latitude, longitude } : null;
  await tx.update({ location });
  return { txId: tx.id, location };
};

const sameLocationCondition = (lat: number, lng: number) => {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new Error('Invalid coordinates');
  }
  return Sequelize.literal(
    `("location"->>'latitude') IS NOT NULL AND ("location"->>'longitude') IS NOT NULL AND ABS(("location"->>'latitude')::double precision - ${Number(lat)}) < 0.00005 AND ABS(("location"->>'longitude')::double precision - ${Number(lng)}) < 0.00005`,
  );
};

export const updateGeoPayeeLocationService = async ({
  userId,
  payeeId,
  latitude,
  longitude,
  isOnline = false,
}: {
  userId: number;
  payeeId: string;
  latitude: number | null;
  longitude: number | null;
  isOnline?: boolean;
}) => {
  const payee = await Payees.findOne({ where: { id: payeeId } });
  if (!payee) throw new NotFoundError({ message: 'Payee not found' });

  const ownerAccounts = await Accounts.findAll({
    where: { userId: payee.userId },
    attributes: ['id'],
    raw: true,
  });
  let writableAccountIds: string[] = [];
  if (payee.userId === userId) {
    writableAccountIds = ownerAccounts.map((a) => a.id);
  } else {
    const shareWrite = await ResourceShares.findOne({
      where: {
        ownerUserId: payee.userId,
        sharedWithUserId: userId,
        resourceType: { [Op.in]: [RESOURCE_TYPES.account, RESOURCE_TYPES.household] },
        permission: SHARE_PERMISSIONS.write,
        acceptedAt: { [Op.not]: null },
      },
      attributes: ['id'],
      raw: true,
    });
    if (!shareWrite) {
      throw new NotFoundError({ message: 'Payee not found' });
    }
    const checks = await Promise.all(
      ownerAccounts.map(async (a) => {
        const access = await canUserAccessResource({
          userId,
          resourceType: RESOURCE_TYPES.account,
          resourceId: a.id,
          requiredPermission: SHARE_PERMISSIONS.write,
        });
        return access.granted ? a.id : null;
      }),
    );
    writableAccountIds = checks.filter((id): id is NonNullable<typeof id> => id !== null);
    if (writableAccountIds.length === 0) {
      throw new NotFoundError({ message: 'Payee not found' });
    }
  }

  const prevLoc = payee.defaultLocation ?? null;

  const sameAsPrevWhere = prevLoc
    ? {
        [Op.or]: [
          { location: { [Op.is]: null } },
          sameLocationCondition(prevLoc.latitude, prevLoc.longitude),
        ],
      }
    : { location: { [Op.is]: null } };

  const txScopeWhere = {
    accountId: { [Op.in]: writableAccountIds },
    payeeId: payee.id,
    deletedAt: null,
  };

  return Payees.sequelize!.transaction(async (transaction) => {
    if (isOnline) {
      await payee.update({ isOnline: true, defaultLocation: null }, { transaction });
      if (prevLoc && writableAccountIds.length > 0) {
        await updateTransactions({
          planned: 'include',
          access: 'unscoped-internal',
          balanceAdjustments: 'include',
          values: { location: null },
          where: {
            ...txScopeWhere,
            [Op.and]: [sameLocationCondition(prevLoc.latitude, prevLoc.longitude)],
          },
          transaction,
        });
      }
      return { payeeId: payee.id, isOnline: true, defaultLocation: null };
    }

    const defaultLocation =
      latitude !== null && longitude !== null ? { latitude, longitude } : null;
    await payee.update({ isOnline: false, defaultLocation }, { transaction });

    if (defaultLocation && writableAccountIds.length > 0) {
      await updateTransactions({
        planned: 'include',
        access: 'unscoped-internal',
        balanceAdjustments: 'include',
        values: { location: defaultLocation },
        where: {
          ...txScopeWhere,
          ...sameAsPrevWhere,
        },
        transaction,
      });
    } else if (prevLoc && writableAccountIds.length > 0) {
      await updateTransactions({
        planned: 'include',
        access: 'unscoped-internal',
        balanceAdjustments: 'include',
        values: { location: null },
        where: {
          ...txScopeWhere,
          [Op.and]: [sameLocationCondition(prevLoc.latitude, prevLoc.longitude)],
        },
        transaction,
      });
    }

    return { payeeId: payee.id, isOnline: false, defaultLocation };
  });
};
