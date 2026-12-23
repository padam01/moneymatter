export type LifeGraphNodeKind = 'root' | 'project' | 'payee' | 'product' | 'category';

export type LifeGraphPeriod = '3m' | '6m' | '1y' | 'all';

export interface LifeGraphNode {
  id: string;
  label: string;
  kind: LifeGraphNodeKind;
  amount: number;
  sharePct: number;
  count: number;
  color: string;
  projectId?: string;
}

export interface LifeGraphLink {
  source: string;
  target: string;
  weight: number;
}

export interface LifeGraphProjectSummary {
  id: string;
  name: string;
  color: string;
  amount: number;
  sharePct: number;
  txCount: number;
  itemCount: number;
  topPayees: Array<{ name: string; amount: number }>;
  topItems: Array<{ name: string; amount: number }>;
}

export interface LifeGraphResponse {
  currencyCode: string;
  period: LifeGraphPeriod;
  totalAmount: number;
  nodes: LifeGraphNode[];
  links: LifeGraphLink[];
  projects: LifeGraphProjectSummary[];
}
