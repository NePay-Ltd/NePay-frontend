/**
 * TanStack Query hooks for Gift Cards.
 */

import { useQuery, useMutation } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import { ApiPaginated, ApiResponse } from "@/lib/types/api";
import type { GiftCardListingDto, GiftCardOrderResponseDto, GiftCardQuoteResponseDto, GiftCardSubmissionType } from "@/lib/types/api";
import { useCustomerQueryScope } from "./use-customer-query";

export interface GiftCardEarnings {
    totalNgn: number;
    cardsSold: number;
}

export const giftCardKeys = {
    all: ["gift-cards"] as const,
    earnings: () => [...giftCardKeys.all, "earnings"] as const,
    catalog: () => [...giftCardKeys.all, "catalog"] as const,
    order: (id: string) => [...giftCardKeys.all, "order", id] as const,
    history: (page: number) => [...giftCardKeys.all, "history", page] as const,
};

/**
 * The caller's own APPROVED gift card sales this month — real data off
 * GET /giftcards/earnings, no mock. `totalNgn`/`cardsSold` used to be a
 * fixed mock value shown to every seller regardless of their actual
 * activity.
 */
export function useGiftCardEarnings() {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useQuery<GiftCardEarnings>({
        queryKey: scope(giftCardKeys.earnings()),
        enabled: customerEnabled,
        queryFn: async ({ signal }) => {
            const res = await apiClient.get<ApiResponse<{ totalNgn: string; cardsSold: number }>>(
                "/giftcards/earnings",
                { params: { period: "month" }, signal },
            );
            return { totalNgn: parseFloat(res.data.data.totalNgn), cardsSold: res.data.data.cardsSold };
        },
    });
}

/**
 * The admin-managed gift card display catalog — GET /giftcards/catalog,
 * public, no auth. This is the storefront's only source of which brands are
 * sellable, their images, countries, and advertised rate. The rate shown
 * here is a preview only; POST /giftcards/quote is the figure that actually
 * binds (it's computed independently by the sell-approval workflow, which
 * this catalog never touches — see GiftCardListingService's own doc comment
 * on why the two are separate modules).
 */
export function useGiftCardCatalog() {
    return useQuery<GiftCardListingDto[]>({
        queryKey: giftCardKeys.catalog(),
        queryFn: async () => {
            const res = await apiClient.get<ApiResponse<GiftCardListingDto[]>>("/giftcards/catalog");
            return res.data.data;
        },
        staleTime: 60 * 1000,
    });
}

interface QuotePayload {
    cardBrand: string;
    faceValueUsd: string;
    quantity: number;
}

export function useGiftCardQuote() {
    return useMutation<GiftCardQuoteResponseDto, Error, QuotePayload>({
        mutationFn: async (payload) => {
            const res = await apiClient.post<ApiResponse<GiftCardQuoteResponseDto>>("/giftcards/quote", payload);
            return res.data.data;
        },
    });
}

interface SellPayload {
    quoteId: string;
    submissionType: GiftCardSubmissionType;
    /** Typed by the seller — required, never OCR-derived. */
    cardCode: string;
    /** Base64 of the LIVE camera capture — required only when submissionType is PHYSICAL. Omitted entirely for ECODE. */
    cardPhotoBase64?: string;
    pin: string;
}

/**
 * Real response is a GiftCardOrder, not a fire-and-forget receipt —
 * `status` is what tells the caller whether this resolved instantly
 * (APPROVED) or needs the honest "under review" state (PENDING_REVIEW).
 * See the sell page's own handling.
 */
export function useSubmitGiftCard() {
    return useMutation<GiftCardOrderResponseDto, Error, SellPayload>({
        mutationFn: async (payload) => {
            const res = await apiClient.post<ApiResponse<GiftCardOrderResponseDto>>("/giftcards/sell", payload);
            return res.data.data;
        },
    });
}

/**
 * The submission-tracker screen's data source — GET /giftcards/:id, the
 * caller's own order. Polls every few seconds while the order is still
 * PENDING_REVIEW so "you'll be notified once it clears" is actually true
 * rather than requiring a manual refresh; stops once a terminal status
 * (APPROVED/REJECTED) is reached.
 */
export function useGiftCardOrder(id: string | null) {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useQuery<GiftCardOrderResponseDto>({
        queryKey: scope(giftCardKeys.order(id ?? "")),
        queryFn: async ({ signal }) => {
            const res = await apiClient.get<ApiResponse<GiftCardOrderResponseDto>>(`/giftcards/${id}`, { signal });
            return res.data.data;
        },
        enabled: customerEnabled && !!id,
        refetchInterval: process.env.NODE_ENV === 'development' ? false : (query) => (query.state.data?.status === "PENDING_REVIEW" ? 5000 : false),
    });
}

/**
 * The one place a seller can see every gift card order they've ever placed
 * — including PENDING_REVIEW and REJECTED orders, which never get a ledger
 * entry and so never appear on the generic /transactions page. GET
 * /giftcards/history, real API, no mock.
 */
export function useGiftCardHistory(page = 1, limit = 20) {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useQuery<ApiPaginated<GiftCardOrderResponseDto>>({
        queryKey: scope(giftCardKeys.history(page)),
        enabled: customerEnabled,
        queryFn: async ({ signal }) => {
            const res = await apiClient.get<ApiResponse<ApiPaginated<GiftCardOrderResponseDto>>>(
                "/giftcards/history",
                { params: { page, limit }, signal },
            );
            return res.data.data;
        },
    });
}
