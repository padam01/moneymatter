import { BadRequestError, Unauthorized } from '@js/errors';
import TransactionWebhooks from '@models/transaction-webhooks.model';
import crypto from 'node:crypto';

export type WidgetTheme = 'dark' | 'purple' | 'emerald' | 'light';
export type WidgetLayout = 'auto' | 'grid' | 'list' | 'hero' | 'budget' | 'envelopes' | 'split';

const THEMES: Record<
  WidgetTheme,
  {
    bgTop: string;
    bgBottom: string;
    cardBg: string;
    title: string;
    label: string;
    text: string;
    positive: string;
    warning: string;
    negative: string;
    accent: string;
    track: string;
  }
> = {
  dark: {
    bgTop: '#111318',
    bgBottom: '#171923',
    cardBg: '#ffffff10',
    title: '#a78bfa',
    label: '#9ca3af',
    text: '#f8fafc',
    positive: '#34d399',
    warning: '#fbbf24',
    negative: '#fb7185',
    accent: '#a78bfa',
    track: '#ffffff20',
  },
  purple: {
    bgTop: '#1e1338',
    bgBottom: '#0f1024',
    cardBg: '#ffffff12',
    title: '#c4b5fd',
    label: '#a5b4fc',
    text: '#ffffff',
    positive: '#6ee7b7',
    warning: '#fcd34d',
    negative: '#fda4af',
    accent: '#c084fc',
    track: '#ffffff24',
  },
  emerald: {
    bgTop: '#06281e',
    bgBottom: '#0b141a',
    cardBg: '#ffffff10',
    title: '#6ee7b7',
    label: '#94a3b8',
    text: '#f8fafc',
    positive: '#34d399',
    warning: '#fbbf24',
    negative: '#fb7185',
    accent: '#2dd4bf',
    track: '#ffffff20',
  },
  light: {
    bgTop: '#ffffff',
    bgBottom: '#f1f5f9',
    cardBg: '#0f172a0c',
    title: '#6d28d9',
    label: '#64748b',
    text: '#0f172a',
    positive: '#059669',
    warning: '#d97706',
    negative: '#e11d48',
    accent: '#7c3aed',
    track: '#0f172a18',
  },
};

const VALID_LAYOUTS = new Set<string>(['auto', 'grid', 'list', 'hero', 'budget', 'envelopes', 'split']);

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
    layoutParam && VALID_LAYOUTS.has(layoutParam) ? (layoutParam as WidgetLayout) : 'auto';
  const theme = THEMES[themeKey];

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    throw new BadRequestError({ message: 'Invalid widget origin URL' });
  }
  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    throw new BadRequestError({ message: 'Invalid widget origin protocol' });
  }

  const query = new URLSearchParams();
  let effectiveFields = fieldsParam?.trim() || '';
  if (!effectiveFields && (layoutKey === 'budget' || layoutKey === 'envelopes')) {
    const configured = Array.isArray(webhook.summaryFields) ? webhook.summaryFields : [];
    if (!configured.some((f) => f.startsWith('budget'))) {
      effectiveFields = [...configured, 'budgetRemaining', 'budgetUsagePct'].join(',');
    }
  }
  if (effectiveFields) query.set('fields', effectiveFields);
  if (timezoneParam?.trim()) query.set('tz', timezoneParam.trim());
  const qs = query.toString();
  const summaryUrl = `${parsedOrigin.origin}/api/v1/webhooks/summary/${encodeURIComponent(rawToken)}${qs ? `?${qs}` : ''}`;

  return `(async function () {
  const SUMMARY_URL = ${JSON.stringify(summaryUrl)};
  const THEME = ${JSON.stringify(theme)};
  const LAYOUT = ${JSON.stringify(layoutKey)};

  function pickColor(card) {
    if (!card) return new Color(THEME.text);
    if (card.key.indexOf("Expense") !== -1 || card.key === "budgetSpent") return new Color(THEME.negative);
    if (card.key.indexOf("Income") !== -1 || card.key === "budgetRemaining" || card.key === "budgetReadyToAssign") {
      return new Color(card.value < 0 ? THEME.negative : THEME.positive);
    }
    if (card.key.indexOf("Net") !== -1) return new Color(card.value < 0 ? THEME.negative : THEME.positive);
    if (card.key === "budgetUsagePct") {
      return new Color(card.value >= 95 ? THEME.negative : card.value >= 75 ? THEME.warning : THEME.positive);
    }
    if (card.key === "portfolioValue" || card.key === "netWorth") return new Color(THEME.accent);
    return new Color(THEME.text);
  }

  function makeProgressBar(pct, width, height) {
    const clamped = Math.max(0, Math.min(100, pct || 0));
    const ctx = new DrawContext();
    ctx.size = new Size(width, height);
    ctx.opaque = false;
    ctx.respectScreenScale = true;

    const bg = new Path();
    bg.addRoundedRect(new Rect(0, 0, width, height), height / 2, height / 2);
    ctx.setFillColor(new Color(THEME.track));
    ctx.addPath(bg);
    ctx.fillPath();

    const fillW = Math.max(height, (width * clamped) / 100);
    const fillColor = clamped >= 95 ? THEME.negative : clamped >= 75 ? THEME.warning : THEME.positive;
    const fg = new Path();
    fg.addRoundedRect(new Rect(0, 0, Math.min(width, fillW), height), height / 2, height / 2);
    ctx.setFillColor(new Color(fillColor));
    ctx.addPath(fg);
    ctx.fillPath();
    return ctx.getImage();
  }

  function drawBudgetFooter(parent, budget, width) {
    if (!budget) return;
    parent.addSpacer(8);
    const top = parent.addStack();
    top.centerAlignContent();
    const bLbl = top.addText(budget.planName || "Budget");
    bLbl.font = Font.mediumSystemFont(10);
    bLbl.textColor = new Color(THEME.label);
    bLbl.lineLimit = 1;
    top.addSpacer();
    const pctColor = budget.usagePct >= 95 ? THEME.negative : budget.usagePct >= 75 ? THEME.warning : THEME.positive;
    const bVal = top.addText(Math.round(budget.usagePct) + "% · " + budget.formattedRemaining);
    bVal.font = Font.boldSystemFont(10);
    bVal.textColor = new Color(pctColor);
    bVal.lineLimit = 1;
    bVal.minimumScaleFactor = 0.7;
    parent.addSpacer(3);
    const img = parent.addImage(makeProgressBar(budget.usagePct, width, 6));
    img.imageSize = new Size(width, 6);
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
    const statusCode = req.response && req.response.statusCode;
    if ((typeof statusCode === "number" && statusCode >= 400) || !data || data.error || !Array.isArray(data.cards)) {
      throw new Error((data && (data.message || data.error)) || ("HTTP " + (statusCode || "error")));
    }
    const dt = new Date(data.updatedAt);
    const ts = header.addText(
      String(dt.getHours()).padStart(2, "0") + ":" + String(dt.getMinutes()).padStart(2, "0")
    );
    ts.font = Font.systemFont(10);
    ts.textColor = new Color(THEME.label);

    const cards = (data.cards || []).filter(function (c) { return c.key.indexOf("budget") !== 0; });
    const allCards = data.cards || [];
    const budget = data.budget || null;
    const family = (typeof config !== "undefined" && config.widgetFamily) ? config.widgetFamily : "medium";
    const resolvedLayout = LAYOUT === "auto" ? (family === "small" ? "list" : "grid") : LAYOUT;

    w.addSpacer(8);

    if (resolvedLayout === "hero") {
      // One big headline KPI + 3 compact mini pills + budget bar
      const primary = allCards.find(function (c) { return c.key === "netWorth"; }) || allCards[0];
      if (primary) {
        const lbl = w.addText(primary.label.toUpperCase());
        lbl.font = Font.semiboldSystemFont(10);
        lbl.textColor = new Color(THEME.label);
        const big = w.addText(primary.formatted);
        big.font = Font.boldSystemFont(family === "small" ? 18 : 24);
        big.textColor = pickColor(primary);
        big.minimumScaleFactor = 0.6;
        big.lineLimit = 1;
      }
      w.addSpacer(6);
      const rest = allCards.filter(function (c) { return !primary || c.key !== primary.key; }).slice(0, family === "small" ? 2 : 3);
      const row = w.addStack();
      row.spacing = 6;
      for (let i = 0; i < rest.length; i++) {
        const c = rest[i];
        const pill = row.addStack();
        pill.layoutVertically();
        pill.backgroundColor = new Color(THEME.cardBg);
        pill.cornerRadius = 8;
        pill.setPadding(5, 7, 5, 7);
        const pl = pill.addText(c.label);
        pl.font = Font.systemFont(9);
        pl.textColor = new Color(THEME.label);
        pl.lineLimit = 1;
        const pv = pill.addText(c.formatted);
        pv.font = Font.boldSystemFont(11);
        pv.textColor = pickColor(c);
        pv.minimumScaleFactor = 0.6;
        pv.lineLimit = 1;
      }
      if (family !== "small") drawBudgetFooter(w, budget, 290);
    } else if (resolvedLayout === "budget" && budget) {
      // Dedicated Budgeting Focus widget
      const planLbl = w.addText(budget.planName || "Budget");
      planLbl.font = Font.semiboldSystemFont(11);
      planLbl.textColor = new Color(THEME.label);
      const rem = w.addText(budget.formattedRemaining);
      rem.font = Font.boldSystemFont(family === "small" ? 18 : 24);
      rem.textColor = new Color(budget.remaining < 0 ? THEME.negative : THEME.positive);
      rem.minimumScaleFactor = 0.6;
      rem.lineLimit = 1;
      const sub = w.addText("Remaining · " + Math.round(budget.usagePct) + "% used");
      sub.font = Font.systemFont(10);
      sub.textColor = new Color(THEME.label);
      w.addSpacer(6);
      const barW = family === "small" ? 130 : 290;
      const barImg = w.addImage(makeProgressBar(budget.usagePct, barW, 10));
      barImg.imageSize = new Size(barW, 10);
      w.addSpacer(6);
      const stats = w.addStack();
      const sLeft = stats.addText("Spent: " + budget.formattedSpent);
      sLeft.font = Font.mediumSystemFont(10);
      sLeft.textColor = new Color(THEME.negative);
      sLeft.lineLimit = 1;
      stats.addSpacer();
      const limitVal = Math.max(0, (Number(budget.remaining) || 0) + (Number(budget.spent) || 0));
      const decimals = (data.currency === "HUF" || data.currency === "JPY") ? 0 : 2;
      const formattedLimit = budget.formattedLimit || (new Intl.NumberFormat(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
      }).format(limitVal) + " " + (data.currency || ""));
      const sRight = stats.addText("Limit: " + formattedLimit);
      sRight.font = Font.mediumSystemFont(10);
      sRight.textColor = new Color(THEME.label);
      sRight.lineLimit = 1;
    } else if (resolvedLayout === "budget" || resolvedLayout === "envelopes") {
      if (resolvedLayout === "envelopes" && budget && budget.lines && budget.lines.length > 0) {
      // Individual Budget Envelopes (lines) with progress bars
      const subHead = w.addStack();
      subHead.centerAlignContent();
      const sTitle = subHead.addText(budget.planName || "Budget Lines");
      sTitle.font = Font.semiboldSystemFont(10);
      sTitle.textColor = new Color(THEME.label);
      subHead.addSpacer();
      if (budget.overspentCount > 0) {
        const ov = subHead.addText(budget.overspentCount + " over");
        ov.font = Font.boldSystemFont(10);
        ov.textColor = new Color(THEME.negative);
      } else {
        const ok = subHead.addText(Math.round(budget.usagePct) + "% used");
        ok.font = Font.semiboldSystemFont(10);
        ok.textColor = new Color(THEME.positive);
      }
      w.addSpacer(6);

      const maxLines = family === "small" ? 3 : family === "large" ? 9 : 4;
      const shownLines = budget.lines.slice(0, maxLines);
      const barW = family === "small" ? 130 : 292;
      for (let i = 0; i < shownLines.length; i++) {
        const ln = shownLines[i];
        const lineTop = w.addStack();
        lineTop.centerAlignContent();
        const nm = lineTop.addText(ln.name);
        nm.font = Font.semiboldSystemFont(family === "small" ? 10 : 11);
        nm.textColor = new Color(THEME.text);
        nm.lineLimit = 1;
        lineTop.addSpacer();
        const statusCol = ln.overspent ? THEME.negative : ln.usagePct >= 75 ? THEME.warning : THEME.positive;
        const stText = ln.overspent
          ? ln.formattedAvailable
          : Math.round(ln.usagePct) + "% · " + ln.formattedAvailable;
        const st = lineTop.addText(stText);
        st.font = Font.boldSystemFont(family === "small" ? 9 : 10);
        st.textColor = new Color(statusCol);
        st.lineLimit = 1;
        st.minimumScaleFactor = 0.7;
        w.addSpacer(2);
        const barImg = w.addImage(makeProgressBar(ln.usagePct, barW, 5));
        barImg.imageSize = new Size(barW, 5);
        if (i < shownLines.length - 1) w.addSpacer(family === "large" ? 6 : 5);
      }
      } else {
        const empty = w.addText("No budget plan data");
        empty.font = Font.mediumSystemFont(11);
        empty.textColor = new Color(THEME.label);
      }
    } else if (resolvedLayout === "split") {
      // Two-column split: left = Cash Flow, right = Balances
      const cols = w.addStack();
      cols.spacing = 10;
      const left = cols.addStack();
      left.layoutVertically();
      left.backgroundColor = new Color(THEME.cardBg);
      left.cornerRadius = 10;
      left.setPadding(8, 10, 8, 10);
      const lt = left.addText("CASH FLOW");
      lt.font = Font.boldSystemFont(9);
      lt.textColor = new Color(THEME.label);
      left.addSpacer(4);
      const leftCards = allCards.filter(function (c) {
        return c.key.indexOf("today") === 0 || c.key.indexOf("month") === 0 || c.key === "savingsRate";
      }).slice(0, 3);
      for (const c of leftCards) {
        const r = left.addText(c.label + ": " + c.formatted);
        r.font = Font.semiboldSystemFont(10);
        r.textColor = pickColor(c);
        r.lineLimit = 1;
        r.minimumScaleFactor = 0.7;
        left.addSpacer(2);
      }

      const right = cols.addStack();
      right.layoutVertically();
      right.backgroundColor = new Color(THEME.cardBg);
      right.cornerRadius = 10;
      right.setPadding(8, 10, 8, 10);
      const rt = right.addText("BALANCES");
      rt.font = Font.boldSystemFont(9);
      rt.textColor = new Color(THEME.label);
      right.addSpacer(4);
      const rightCards = allCards.filter(function (c) {
        return c.key === "liquidBalance" || c.key === "portfolioValue" || c.key === "netWorth";
      }).slice(0, 3);
      for (const c of rightCards) {
        const r = right.addText(c.label + ": " + c.formatted);
        r.font = Font.semiboldSystemFont(10);
        r.textColor = pickColor(c);
        r.lineLimit = 1;
        r.minimumScaleFactor = 0.7;
        right.addSpacer(2);
      }
      if (family !== "small") drawBudgetFooter(w, budget, 290);
    } else if (resolvedLayout === "grid") {
      // 2x2 KPI grid (+ optional budget bar)
      const shown = (cards.length >= 2 ? cards : allCards).slice(0, family === "large" ? 6 : 4);
      for (let i = 0; i < shown.length; i += 2) {
        const row = w.addStack();
        row.spacing = 8;
        const slice = shown.slice(i, i + 2);
        for (let j = 0; j < slice.length; j++) {
          const card = slice[j];
          const cell = row.addStack();
          cell.layoutVertically();
          cell.backgroundColor = new Color(THEME.cardBg);
          cell.cornerRadius = 10;
          cell.setPadding(6, 9, 6, 9);
          const lbl = cell.addText(card.label);
          lbl.font = Font.systemFont(10);
          lbl.textColor = new Color(THEME.label);
          lbl.lineLimit = 1;
          const val = cell.addText(card.formatted);
          val.font = Font.boldSystemFont(13);
          val.textColor = pickColor(card);
          val.minimumScaleFactor = 0.65;
          val.lineLimit = 1;
          if (j === 0) row.addSpacer();
        }
        if (i + 2 < shown.length) w.addSpacer(6);
      }
      if (family !== "small") drawBudgetFooter(w, budget, 290);
    } else {
      // Compact list
      const maxItems = family === "small" ? 3 : family === "large" ? 8 : 5;
      const shown = allCards.slice(0, maxItems);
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
