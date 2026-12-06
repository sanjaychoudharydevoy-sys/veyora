export interface StoreSettings {
  storeName: string;
  currency: string;
  freeShippingThreshold: number;
  standardShippingFee: number;
  expressShippingFee: number;
  taxRate: number;
  taxInclusive: boolean;
  enableExpress: boolean;
  updatedAt?: string;
}
