<script lang="ts" setup>
import { loadTransactionById, loadTransactionsByTransferId } from '@/api/transactions';
import { useNotificationCenter } from '@/components/notification-center';
import TransactionDetailsModal from '@/components/transactions-list/transaction-details-modal.vue';
import { CUSTOM_BREAKPOINTS, useWindowBreakpoints } from '@/composable/window-breakpoints';
import { isTwoLegTransfer, type TransactionModel } from '@bt/shared/types';
import { useQueryClient } from '@tanstack/vue-query';
import { defineAsyncComponent, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const ManageTransactionDialogContent = defineAsyncComponent(
  () => import('@/components/dialogs/manage-transaction/dialog-content.vue'),
);

const { t } = useI18n();
const { addErrorNotification } = useNotificationCenter();
const queryClient = useQueryClient();
const isMobile = useWindowBreakpoints(CUSTOM_BREAKPOINTS.uiMobile);

const isOpen = ref(false);
const activeTransaction = ref<TransactionModel | undefined>(undefined);
const activeOppositeTransaction = ref<TransactionModel | undefined>(undefined);
const isLoading = ref(false);

const invalidateReceiptQueries = async () => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['receipt-products'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-product-details'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-brands'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-brand-items'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-analytics'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-unprocessed-attachments'] }),
    queryClient.invalidateQueries({ queryKey: ['email-receipt-inbox'] }),
    queryClient.invalidateQueries({ queryKey: ['stats', 'data-quality'] }),
  ]);
};

const openTransaction = async ({ transactionId }: { transactionId: string }) => {
  if (isLoading.value) return;
  isLoading.value = true;
  try {
    const tx = await loadTransactionById({ id: transactionId });
    if (!tx) {
      addErrorNotification(t('analytics.receiptItems.notifications.transactionLoadFailed'));
      return;
    }
    let oppositeTx: TransactionModel | undefined;
    if (isTwoLegTransfer(tx.transferNature) && tx.transferId) {
      const legs = await loadTransactionsByTransferId(tx.transferId);
      oppositeTx = legs?.find((leg) => leg.id !== tx.id);
    }
    activeTransaction.value = tx;
    activeOppositeTransaction.value = oppositeTx;
    isOpen.value = true;
  } catch (error) {
    addErrorNotification(
      error instanceof Error ? error.message : t('analytics.receiptItems.notifications.transactionLoadFailed'),
    );
  } finally {
    isLoading.value = false;
  }
};

const handleUpdateOpen = (next: boolean) => {
  isOpen.value = next;
  if (!next) {
    activeTransaction.value = undefined;
    activeOppositeTransaction.value = undefined;
    void invalidateReceiptQueries();
  }
};

defineExpose({ openTransaction });
</script>

<template>
  <TransactionDetailsModal :open="isOpen" :mobile="isMobile" @update:open="handleUpdateOpen">
    <ManageTransactionDialogContent
      v-if="activeTransaction"
      :transaction="activeTransaction"
      :opposite-transaction="activeOppositeTransaction"
      @close-modal="handleUpdateOpen(false)"
    />
  </TransactionDetailsModal>
</template>
