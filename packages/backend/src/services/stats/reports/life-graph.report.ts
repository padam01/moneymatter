import {
  type LifeGraphLink,
  type LifeGraphNode,
  type LifeGraphPeriod,
  type LifeGraphProjectSummary,
  type LifeGraphResponse,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import { toZonedDateString } from '@common/utils/date';
import Categories from '@models/categories.model';
import Payees from '@models/payees.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import Tags from '@models/tags.model';
import TransactionTags from '@models/transaction-tags.model';
import { getBaseCurrency } from '@models/users-currencies.model';
import { statsTransactions } from '@services/stats/stats-transactions';
import { subMonths } from 'date-fns';
import { Op } from 'sequelize';

interface GetLifeGraphParams {
  userId: number;
  period?: LifeGraphPeriod;
  timezone?: string;
}

interface ProjectRule {
  id: string;
  name: string;
  color: string;
  keywords: string[];
}

const PROJECT_RULES: ProjectRule[] = [
  {
    id: 'dining-convenience',
    name: 'Dining & Delivery',
    color: '#ec4899',
    keywords: [
      'mcdonald',
      'kfc',
      'burger',
      'pizza',
      'kiszállítás',
      'kiszallitas',
      'szolgáltatási díj',
      'szolgaltatasi dij',
      'jegeskávé',
      'jegeskave',
      'csónakburgonya',
      'étterem',
      'wolt',
      'foodora',
      'kávé',
      'kave',
      'sör',
      'sor',
      'starbucks',
    ],
  },
  {
    id: 'daily-groceries',
    name: 'Daily Groceries',
    color: '#22c55e',
    keywords: [
      'lidl',
      'spar',
      'coop',
      'aldi',
      'tesco',
      'auchan',
      'penny',
      'kenyér',
      'zsemle',
      'sajt',
      'alma',
      'banán',
      'tej',
      'sonka',
      'májas',
      'tarja',
      'csokoládé',
      'ostyaszelet',
      'groceries',
      'élelmiszer',
    ],
  },
  {
    id: 'moto-mobility',
    name: 'Moto & Mobility',
    color: '#f97316',
    keywords: [
      'honda',
      'gmoto',
      'motor',
      'lánc',
      'lanckeno',
      'csapágy',
      'máv',
      'mav',
      'kerékpár',
      'kerekpar',
      'helyjegy',
      'országbérlet',
      'orszagberlet',
      'bérlet',
      'berlet',
      'vonat',
      'üzemanyag',
      'benzinkút',
      'mol',
      'shell',
      'omv',
      'egümotors',
      'jaszmotor',
      'motozem',
      'oem-parts',
    ],
  },
  {
    id: 'homelab-tech',
    name: 'Homelab & Tech',
    color: '#3b82f6',
    keywords: [
      'domain',
      'palanet',
      'nemzetialgoritmus',
      'minecraft',
      'pebblehost',
      'iphone',
      'apple',
      'cpu',
      'tme.hu',
      'symbolab',
      'hosting',
      'server',
      'szerver',
      'antenna',
      'kijelző',
      'akkumulátor',
      'védőfólia',
      'modulshop',
      'appleking',
      'fixservis',
      'alza',
    ],
  },
  {
    id: 'diy-workshop',
    name: 'DIY & Workshop',
    color: '#eab308',
    keywords: [
      'diy',
      'szerszám',
      'szerszam',
      '3d jake',
      'polylite',
      'filament',
      'pla',
      'ragasztó',
      'ragaszto',
      'szalag',
      'csavar',
      'csiszer',
      'késkészlet',
      'precíziós',
    ],
  },
];

const FALLBACK_PROJECT = {
  id: 'general-life',
  name: 'General & Other',
  color: '#8b5cf6',
};

const round2 = (v: number): number => Math.round(v * 100) / 100;

const matchProject = (haystack: string): { id: string; name: string; color: string } => {
  const lower = haystack.toLowerCase().replace(/apple\s*pay/g, '');
  for (const rule of PROJECT_RULES) {
    if (rule.keywords.some((kw) => lower.includes(kw))) {
      return { id: rule.id, name: rule.name, color: rule.color };
    }
  }
  return FALLBACK_PROJECT;
};

export const getLifeGraphReport = async ({
  userId,
  period = '1y',
  timezone = 'UTC',
}: GetLifeGraphParams): Promise<LifeGraphResponse> => {
  const now = new Date();
  const todayStr = toZonedDateString({ date: now, timezone });
  let fromStr: string | undefined;
  if (period === '3m') fromStr = toZonedDateString({ date: subMonths(now, 3), timezone });
  else if (period === '6m') fromStr = toZonedDateString({ date: subMonths(now, 6), timezone });
  else if (period === '1y') fromStr = toZonedDateString({ date: subMonths(now, 12), timezone });

  const [baseCurrency, txResult, tags] = await Promise.all([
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
      attributes: ['id', 'time', 'refAmount', 'note', 'categoryId', 'payeeId'],
      include: [
        { model: Categories, attributes: ['id', 'name'], required: false },
        { model: Payees, attributes: ['id', 'name'], required: false },
      ],
    }),
    Tags.findAll({ where: { userId }, attributes: ['id', 'name'], raw: true }),
  ]);

  const txIds = txResult.rows.map((r) => r.id);

  const [receiptItems, txTags] = await Promise.all([
    txIds.length > 0
      ? ReceiptItems.findAll({
          where: { userId, transactionId: { [Op.in]: txIds } },
          attributes: ['id', 'transactionId', 'rawName', 'totalPrice', 'productId'],
          include: [{ model: Products, attributes: ['id', 'name'], required: false }],
        })
      : Promise.resolve([]),
    txIds.length > 0
      ? TransactionTags.findAll({
          where: { transactionId: { [Op.in]: txIds } },
          attributes: ['transactionId', 'tagId'],
          raw: true,
        })
      : Promise.resolve([]),
  ]);

  const tagNameById = new Map(tags.map((t) => [t.id, t.name]));
  const tagsByTx = new Map<string, string[]>();
  for (const row of txTags) {
    const name = tagNameById.get(row.tagId);
    if (!name) continue;
    const list = tagsByTx.get(row.transactionId) ?? [];
    list.push(name);
    tagsByTx.set(row.transactionId, list);
  }

  const itemsByTx = new Map<string, typeof receiptItems>();
  for (const item of receiptItems) {
    const list = itemsByTx.get(item.transactionId) ?? [];
    list.push(item);
    itemsByTx.set(item.transactionId, list);
  }

  interface ProjectAcc {
    id: string;
    name: string;
    color: string;
    amount: number;
    txIds: Set<string>;
    itemCount: number;
    payees: Map<string, number>;
    items: Map<string, number>;
  }

  const projectsMap = new Map<string, ProjectAcc>();
  const ensureProject = (proj: { id: string; name: string; color: string }): ProjectAcc => {
    let acc = projectsMap.get(proj.id);
    if (!acc) {
      acc = {
        ...proj,
        amount: 0,
        txIds: new Set(),
        itemCount: 0,
        payees: new Map(),
        items: new Map(),
      };
      projectsMap.set(proj.id, acc);
    }
    return acc;
  };

  let totalAmount = 0;

  for (const tx of txResult.rows) {
    const txAmount = Math.abs(tx.refAmount.toNumber());
    if (txAmount <= 0) continue;
    totalAmount += txAmount;

    const payeeName = tx.payee?.name ?? 'Unknown store';
    const catName = tx.category?.name ?? '';
    const txTagNames = (tagsByTx.get(tx.id) ?? []).join(' ');
    const txItems = itemsByTx.get(tx.id);

    if (txItems && txItems.length > 0) {
      const itemsSum = txItems.reduce((s, it) => s + Math.abs(it.totalPrice.toNumber()), 0);
      const scale = itemsSum > 0 ? txAmount / itemsSum : 1;

      for (const item of txItems) {
        const itemLabel = item.product?.name ?? item.rawName;
        const rawVal = Math.abs(item.totalPrice.toNumber()) * scale;
        const val = rawVal > 0 ? rawVal : txAmount / txItems.length;
        const proj = matchProject(`${itemLabel} ${payeeName} ${catName} ${txTagNames}`);
        const acc = ensureProject(proj);
        acc.amount += val;
        acc.txIds.add(tx.id);
        acc.itemCount += 1;
        acc.payees.set(payeeName, (acc.payees.get(payeeName) ?? 0) + val);
        acc.items.set(itemLabel, (acc.items.get(itemLabel) ?? 0) + val);
      }
    } else {
      const rawNote = (tx.note ?? '')
        .replace(/^\d{4}\.\d{2}\.\d{2}\s+\d{6,}\s*/g, '')
        .trim();
      const label = rawNote || catName || payeeName;
      const proj = matchProject(`${tx.note ?? ''} ${payeeName} ${catName} ${txTagNames}`);
      const acc = ensureProject(proj);
      acc.amount += txAmount;
      acc.txIds.add(tx.id);
      acc.payees.set(payeeName, (acc.payees.get(payeeName) ?? 0) + txAmount);
      acc.items.set(label, (acc.items.get(label) ?? 0) + txAmount);
    }
  }

  const sortedProjects = Array.from(projectsMap.values()).sort((a, b) => b.amount - a.amount);

  const nodes: LifeGraphNode[] = [
    {
      id: 'root',
      label: 'Total Spend',
      kind: 'root',
      amount: round2(totalAmount),
      sharePct: 100,
      count: txResult.rows.length,
      color: '#ffffff',
    },
  ];
  const links: LifeGraphLink[] = [];
  const projects: LifeGraphProjectSummary[] = [];

  const seenPayeeNodes = new Set<string>();
  const seenItemNodes = new Set<string>();

  for (const proj of sortedProjects) {
    const projNodeId = `project:${proj.id}`;
    const sharePct = totalAmount > 0 ? round2((proj.amount / totalAmount) * 100) : 0;

    nodes.push({
      id: projNodeId,
      label: proj.name,
      kind: 'project',
      amount: round2(proj.amount),
      sharePct,
      count: proj.txIds.size,
      color: proj.color,
      projectId: proj.id,
    });
    links.push({
      source: 'root',
      target: projNodeId,
      weight: round2(proj.amount),
    });

    const topPayees = Array.from(proj.payees.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([name, amount]) => ({ name, amount: round2(amount) }));

    const topItems = Array.from(proj.items.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, amount]) => ({ name, amount: round2(amount) }));

    for (const p of topPayees) {
      const payeeNodeId = `payee:${p.name}`;
      if (!seenPayeeNodes.has(payeeNodeId)) {
        seenPayeeNodes.add(payeeNodeId);
        nodes.push({
          id: payeeNodeId,
          label: p.name,
          kind: 'payee',
          amount: p.amount,
          sharePct: totalAmount > 0 ? round2((p.amount / totalAmount) * 100) : 0,
          count: 1,
          color: '#94a3b8',
          projectId: proj.id,
        });
      }
      links.push({
        source: projNodeId,
        target: payeeNodeId,
        weight: p.amount,
      });
    }

    for (const it of topItems) {
      const itemNodeId = `product:${proj.id}:${it.name}`;
      if (!seenItemNodes.has(itemNodeId)) {
        seenItemNodes.add(itemNodeId);
        nodes.push({
          id: itemNodeId,
          label: it.name,
          kind: 'product',
          amount: it.amount,
          sharePct: totalAmount > 0 ? round2((it.amount / totalAmount) * 100) : 0,
          count: 1,
          color: proj.color,
          projectId: proj.id,
        });
      }
      links.push({
        source: projNodeId,
        target: itemNodeId,
        weight: it.amount,
      });
    }

    projects.push({
      id: proj.id,
      name: proj.name,
      color: proj.color,
      amount: round2(proj.amount),
      sharePct,
      txCount: proj.txIds.size,
      itemCount: proj.itemCount,
      topPayees,
      topItems,
    });
  }

  return {
    currencyCode: baseCurrency?.currencyCode ?? 'EUR',
    period,
    totalAmount: round2(totalAmount),
    nodes,
    links,
    projects,
  };
};
