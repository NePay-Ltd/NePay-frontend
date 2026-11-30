/** TanStack Query hooks for the live customer referral summary. */

import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import type { ApiResponse } from "@/lib/types/api";
import { useCustomerQueryScope } from "./use-customer-query";

export interface ReferralSummary {
    referralCode: string;
    totalReferred: number;
    verifiedCount: number;
}

export const referralKeys = {
    all: ["referrals"] as const,
    me: () => [...referralKeys.all, "me"] as const,
};

export function useReferralSummary() {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useQuery<ReferralSummary>({
        queryKey: scope(referralKeys.me()),
        enabled: customerEnabled,
        queryFn: async ({ signal }) => {
            const response = await apiClient.get<ApiResponse<ReferralSummary>>("/referrals/me", { signal });
            return response.data.data;
        },
    });
}
