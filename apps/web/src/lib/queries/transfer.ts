/**
 * TanStack Query hooks for the Transfer section.
 */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient, getTokens } from "@/lib/api-client";
import { ResolveAccountResponseDto, WithdrawalResponseDto, WithdrawalRepeatDto, ApiResponse, FeeSchedule } from "@/lib/types/api";
import { useCustomerQueryScope } from "./use-customer-query";

/**
 * "Repeat transfer" on a receipt: a past transfer's bank, account and amount, from its ledger entry id (the transfer
 * itself or its refund). The receipt only puts the id in the URL (/transfer?repeat=<id>), never the account number;
 * the transfer page fetches this, fills the form, and the customer still confirms with their PIN.
 */
export async function fetchRepeatTransfer(
    ledgerEntryId: string,
    options?: { signal?: AbortSignal; expectedUserId?: string | null },
): Promise<WithdrawalRepeatDto> {
    const signal = options?.signal;
    const expectedUserId = options?.expectedUserId;
    const stale = () => new DOMException("Repeat transfer request aborted", "AbortError");
    if (signal?.aborted) throw stale();

    const res = await apiClient.get<ApiResponse<WithdrawalRepeatDto>>(
        `/withdrawals/repeat/${encodeURIComponent(ledgerEntryId)}`,
        signal ? { signal } : undefined,
    );
    // An account switch aborts the request and replaces the stored token pair
    // synchronously. Check both: an answer that lands just before React runs the
    // effect cleanup must still never be handed back as the new account's data.
    if (signal?.aborted || (expectedUserId && getTokens()?.user.id !== expectedUserId)) throw stale();
    return res.data.data;
}

export interface Bank {
    bankCode: string;
    bankName: string;
}

export interface SavedBankAccount {
    id: string;
    accountName: string;
    accountNumber: string;
    bankName: string;
    bankCode: string;
    iconUrl?: string;
    lastUsedAt?: string;
}

export const transferKeys = {
    all: ["transfer"] as const,
    bankList: () => [...transferKeys.all, "bankList"] as const,
    savedAccounts: () => [...transferKeys.all, "savedAccounts"] as const,
    status: (id: string) => [...transferKeys.all, "status", id] as const,
    fees: () => ["fees"] as const,
};

/** Current withdrawal/deposit fee bands, so the fee can be shown before the customer confirms. */
export function useFees() {
    return useQuery<FeeSchedule>({
        queryKey: transferKeys.fees(),
        queryFn: async () => {
            const res = await apiClient.get<ApiResponse<FeeSchedule>>("/fees");
            return res.data.data;
        },
        staleTime: 5 * 60 * 1000,
    });
}

export function useBankList() {
    return useQuery<Bank[]>({
        queryKey: transferKeys.bankList(),
        queryFn: async () => {
            const res = await apiClient.get<ApiResponse<Bank[]>>("/withdrawals/banks");
            return res.data.data;
        },
        staleTime: Infinity,
    });
}

export function useSavedBankAccounts() {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useQuery<SavedBankAccount[]>({
        queryKey: scope(transferKeys.savedAccounts()),
        enabled: customerEnabled,
        queryFn: async ({ signal }) => {
            const res = await apiClient.get<ApiResponse<SavedBankAccount[]>>("/withdrawals/accounts", { signal });
            return res.data.data;
        },
    });
}

export function useResolveBankAccount() {
    return useMutation<ResolveAccountResponseDto, Error, { accountNumber: string; bankCode: string }>({
        mutationFn: async ({ accountNumber, bankCode }) => {
            const res = await apiClient.get<ApiResponse<ResolveAccountResponseDto>>(
                `/withdrawals/resolve-account?accountNumber=${accountNumber}&bankCode=${bankCode}`
            );
            return res.data.data;
        },
    });
}

export function useSaveBankAccount() {
    const queryClient = useQueryClient();
    return useMutation<SavedBankAccount, Error, { accountNumber: string; bankCode: string; accountName: string }>({
        mutationFn: async ({ accountNumber, bankCode, accountName }) => {
            const res = await apiClient.post<ApiResponse<SavedBankAccount>>("/withdrawals/accounts", { accountNumber, bankCode, accountName });
            return res.data.data;
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: transferKeys.savedAccounts() });
        },
    });
}

export function useDeleteBankAccount() {
    const queryClient = useQueryClient();
    return useMutation<void, Error, string>({
        mutationFn: async (accountId) => {
            await apiClient.delete(`/withdrawals/accounts/${accountId}`);
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: transferKeys.savedAccounts() });
        },
    });
}

export function useInitiateTransfer() {
    return useMutation<
        WithdrawalResponseDto,
        Error,
        {
            amount: string;
            resolutionToken: string;
            pin: string;
            bankCode: string;
                        accountNumber: string;
            accountName: string;
            /** Optional note from the sender — omitted entirely when empty, so nothing is recorded or shown on the receipt. */
            narration?: string;
        }
    >({
        mutationFn: async (payload) => {
            const res = await apiClient.post<ApiResponse<WithdrawalResponseDto>>("/withdrawals", payload);
            return res.data.data;
        },
    });
}

export function useTransferStatus(withdrawalId: string | null) {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useQuery<WithdrawalResponseDto>({
        queryKey: scope(transferKeys.status(withdrawalId!)),
        queryFn: async ({ signal }) => {
            const res = await apiClient.get<ApiResponse<WithdrawalResponseDto>>(`/withdrawals/${withdrawalId}`, { signal });
            return res.data.data;
        },
        enabled: customerEnabled && !!withdrawalId,
        // Stop only on a terminal withdrawal status. Missing data and future
        // statuses keep polling, matching the services status hook's pattern.
        refetchInterval: process.env.NODE_ENV === 'development' ? false : (query) => {
            const status = query.state.data?.status;
            return status !== "COMPLETED" && status !== "FAILED" ? 3000 : false;
        },
    });
}
