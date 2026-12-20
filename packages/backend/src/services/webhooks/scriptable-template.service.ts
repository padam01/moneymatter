import { Unauthorized } from '@js/errors';
import TransactionWebhooks from '@models/transaction-webhooks.model';
import crypto from 'node:crypto';

export type WidgetTheme = 'dark' | 'purple' | 'emerald' | 'light';
export type WidgetLayout = 'auto' | 'grid' | 'list';

const THEMES: Record<
  WidgetTheme,
  {
    bgTop: string;
    bgBottom: string;
    title: string;
    label: string;
    text: string;
    positive: string;
    negative: string;
    accent: string;
  }
> = {
  dark: {
    bgTop: '#111318',
    bgBottom: '#171923',
    title: '#a78bfa',
    label: '#9ca3af',
    text: '#f8fafc',
    positive: '#34d399',
    negative: '#fb7185',
    accent: '#a78bfa',
  },
  purple: {
    bgTop: '#1e1338',
    bgBottom: '#0f1024',
    title: '#c4b5fd',
    label: '#a5b4fc',
    text: '#ffffff',
    positive: '#6ee7b7',
    negative: '#fda4af',
    accent: '#c084fc',
  },
  emerald: {
    bgTop: '#06281e',
    bgBottom: '#0b141a',
    title: '#6ee7b7',
    label: '#94a3b8',
    text: '#f8fafc',
    positive: '#34d399',
    negative: '#fb7185',
    accent: '#2dd4bf',
  },
  light: {
    bgTop: '#ffffff',
    bgBottom: '#f1f5f9',
    title: '#6d28d9',
    label: '#64748b',
    text: '#0f172a',
    positive: '#059669',
    negative: '#e11d48',
    accent: '#7c3aed',
  },
};

const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

const safeTokenEqual = (hashA: string, hashB: string): boolean => {
  const bufA = Buffer.from(hashA, 'hex');
  const bufB = Buffer.from(hashB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

export const generateScriptableWidgetJs = async ({
  rawToken,
  origin,
  themeParam,
  layoutParam,
  fieldsParam,
  timezoneParam,
}: {
  rawToken: string;
  origin: string;
  themeParam?: string;
  layoutParam?: string;
  fieldsParam?: string;
  timezoneParam?: string;
}): Promise<string> => {
  if (!rawToken || rawToken.length < 16) {
    throw new Unauthorized({ message: 'Invalid widget token' });
  }

  const incomingHash = hashToken(rawToken);
  const webhook = await TransactionWebhooks.findOne({ where: { tokenHash: incomingHash } });
  if (!webhook || !safeTokenEqual(webhook.tokenHash, incomingHash)) {
    throw new Unauthorized({ message: 'Invalid widget token' });
  }
  if (!webhook.isEnabled || !webhook.allowSummaryRead) {
    throw new Unauthorized({ message: 'Summary API is disabled for this token' });
  }

  const themeKey: WidgetTheme =
    themeParam && themeParam in THEMES ? (themeParam as WidgetTheme) : 'dark';
  const layoutKey: WidgetLayout =
    layoutParam === 'grid' || layoutParam === 'list' ? layoutParam : 'auto';
  const theme = THEMES[themeKey];

  const query = new URLSearchParams();
  if (fieldsParam?.trim()) query.set('fields', fieldsParam.trim());
  if (timezoneParam?.trim()) query.set('tz', timezoneParam.trim());
  const qs = query.toString();
  const summaryUrl = `${origin.replace(/\/+$/, '')}/api/v1/webhooks/summary/${rawToken}${qs ? `?${qs}` : ''}`;

  // Returned as a self-contained promise-returning script so both:
  //   1) `await eval(await new Request(url).loadString())` (loader mode), and
  //   2) direct standalone Scriptable `.js` file execution
  // work cleanly without top-level `await` syntax errors.
  return `(async function () {
  const SUMMARY_URL = ${JSON.stringify(summaryUrl)};
  const THEME = ${JSON.stringify(theme)};
  const LAYOUT = ${JSON.stringify(layoutKey)};

  function pickColor(card) {
    if (card.key.indexOf("Expense") !== -1) return new Color(THEME.negative);
    if (card.key.indexOf("Income") !== -1 || (card.key.indexOf("Net") !== -1 && card.value > 0)) {
      return new Color(THEME.positive);
    }
    if (card.key.indexOf("Net") !== -1 && card.value < 0) return new Color(THEME.negative);
    if (card.key === "portfolioValue" || card.key === "netWorth") return new Color(THEME.accent);
    return new Color(THEME.text);
  }

  const w = new ListWidget();
  const grad = new LinearGradient();
  grad.colors = [new Color(THEME.bgTop), new Color(THEME.bgBottom)];
  grad.locations = [0, 1];
  w.backgroundGradient = grad;
  w.setPadding(12, 14, 12, 14);
  w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);

  const header = w.addStack();
  header.centerAlignContent();
  const title = header.addText("MoneyMatter");
  title.font = Font.boldSystemFont(12);
  title.textColor = new Color(THEME.title);
  header.addSpacer();

  try {
    const req = new Request(SUMMARY_URL);
    req.timeoutInterval = 10;
    const data = await req.loadJSON();
    const dt = new Date(data.updatedAt);
    const ts = header.addText(
      String(dt.getHours()).padStart(2, "0") + ":" + String(dt.getMinutes()).padStart(2, "0")
    );
    ts.font = Font.systemFont(10);
    ts.textColor = new Color(THEME.label);

    w.addSpacer(8);

    const cards = data.cards || [];
    const family = (typeof config !== "undefined" && config.widgetFamily) ? config.widgetFamily : "medium";
    const maxItems = family === "small" ? 3 : family === "large" ? 8 : 4;
    const shown = cards.slice(0, maxItems);
    const useGrid = LAYOUT === "grid" || (LAYOUT === "auto" && family === "medium" && shown.length >= 4);

    if (useGrid && shown.length >= 2) {
      for (let i = 0; i < shown.length; i += 2) {
        const row = w.addStack();
        const slice = shown.slice(i, i + 2);
        for (let j = 0; j < slice.length; j++) {
          const card = slice[j];
          const cell = row.addStack();
          cell.layoutVertically();
          const lbl = cell.addText(card.label);
          lbl.font = Font.systemFont(10);
          lbl.textColor = new Color(THEME.label);
          lbl.lineLimit = 1;
          const val = cell.addText(card.formatted);
          val.font = Font.boldSystemFont(14);
          val.textColor = pickColor(card);
          val.minimumScaleFactor = 0.65;
          val.lineLimit = 1;
          if (j === 0) row.addSpacer();
        }
        if (i + 2 < shown.length) w.addSpacer(8);
      }
    } else {
      for (let i = 0; i < shown.length; i++) {
        const card = shown[i];
        const row = w.addStack();
        row.centerAlignContent();
        const lbl = row.addText(card.label);
        lbl.font = Font.systemFont(family === "small" ? 10 : 12);
        lbl.textColor = new Color(THEME.label);
        lbl.lineLimit = 1;
        row.addSpacer();
        const val = row.addText(card.formatted);
        val.font = Font.boldSystemFont(family === "small" ? 11 : 13);
        val.textColor = pickColor(card);
        val.minimumScaleFactor = 0.65;
        val.lineLimit = 1;
        if (i < shown.length - 1) w.addSpacer(family === "small" ? 4 : 6);
      }
    }
  } catch (err) {
    w.addSpacer(8);
    const msg = w.addText("Offline / check network or VPN");
    msg.font = Font.systemFont(11);
    msg.textColor = new Color(THEME.negative);
  }

  Script.setWidget(w);
  if (typeof config !== "undefined" && !config.runsInWidget) {
    await w.presentMedium();
  }
  Script.complete();
})();
`;
};
