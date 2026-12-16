import { apiClient } from "./api-client";
import {
  PaymentRefundDto,
  PaymentDetailsDto,
  RecoverableRefundIntentsResponseDto,
} from "@veyora/types";

export interface AdminRefundPayload {
  amount?: number;
  reason?: string;
  idempotencyKey: string;
}

export const adminPaymentApi = {
  refundPayment(orderId: string, payload: AdminRefundPayload): Promise<PaymentRefundDto> {
    return apiClient.post<PaymentRefundDto>(`/admin/payments/${orderId}/refund`, payload, {
      headers: {
        "X-Idempotency-Key": payload.idempotencyKey,
      },
    });
  },

  getRecoverableRefundIntents(orderId: string): Promise<RecoverableRefundIntentsResponseDto> {
    return apiClient.get<RecoverableRefundIntentsResponseDto>(
      `/admin/payments/${orderId}/refund-intents/recoverable`
    );
  },

  getPaymentStatus(orderId: string): Promise<PaymentDetailsDto> {
    return apiClient.get<PaymentDetailsDto>(`/payments/status/${orderId}`);
  },

  reconcilePayment(orderId: string): Promise<{
    orderId: string;
    reconciled: boolean;
    outcome: string;
    paymentStatus: string;
    orderStatus: string;
  }> {
    return apiClient.post(`/admin/payments/${orderId}/reconcile`, {});
  },
};
