export type GeoMapPeriod = '3m' | '6m' | '1y' | 'all';

export type GeoLocationSource =
  | 'tx_gps'
  | 'payee_saved'
  | 'auto_city'
  | 'online'
  | 'auto_online'
  | 'unmapped';

export interface GeoPresetCity {
  name: string;
  latitude: number;
  longitude: number;
}

export interface GeoCityCluster {
  key: string;
  city: string;
  latitude: number;
  longitude: number;
  totalAmount: number;
  txCount: number;
  payeesCount: number;
  source: 'gps' | 'payee' | 'auto';
  topPayees: Array<{ name: string; amount: number; count: number }>;
}

export interface GeoPinPoint {
  txId: string;
  date: string;
  payeeName: string;
  note: string;
  amount: number;
  latitude: number;
  longitude: number;
  source: 'gps' | 'payee' | 'auto';
}

export interface GeoPayeeReviewRow {
  payeeId: string;
  payeeName: string;
  txCount: number;
  totalAmount: number;
  source: GeoLocationSource;
  cityLabel: string | null;
  latitude: number | null;
  longitude: number | null;
  sampleNote: string;
}

export interface GeoTxReviewRow {
  txId: string;
  date: string;
  payeeName: string;
  amount: number;
  note: string;
  source: GeoLocationSource;
  cityLabel: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface GeoMapResponse {
  currencyCode: string;
  period: GeoMapPeriod;
  mappedTxCount: number;
  totalTxCount: number;
  mappedAmount: number;
  totalAmount: number;
  onlineTxCount: number;
  onlineAmount: number;
  clusters: GeoCityCluster[];
  pins: GeoPinPoint[];
  payees: GeoPayeeReviewRow[];
  transactions: GeoTxReviewRow[];
  presets: GeoPresetCity[];
}

export interface UpdateGeoPayeeLocationPayload {
  latitude: number | null;
  longitude: number | null;
  isOnline?: boolean;
}
