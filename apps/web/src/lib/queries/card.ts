/**
 * TanStack Query hooks for the Virtual Card Waitlist module.
 */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import { ApiResponse } from "@/lib/types/api";
import { useCustomerQueryScope } from "./use-customer-query";

export const cardKeys = {
    all: ["card"] as const,
    waitlist: () => [...cardKeys.all, "waitlist"] as const,
};

export function useWaitlistStatus() {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useQuery<boolean>({
        queryKey: scope(cardKeys.waitlist()),
        enabled: customerEnabled,
        queryFn: async ({ signal }) => {
            const res = await apiClient.get<ApiResponse<{ onWaitlist: boolean }>>("/card/waitlist/status", { signal });
            return res.data.data.onWaitlist;
        },
    });
}

export function useJoinWaitlist() {
    const queryClient = useQueryClient();
    const { scope } = useCustomerQueryScope();

    return useMutation<void, Error, void>({
        mutationFn: async () => {
            await apiClient.post("/card/waitlist");
        },
        onSuccess: () => {
            // Update UI to reflect the joined status immediately
            queryClient.setQueryData(scope(cardKeys.waitlist()), true);
        },
    });
}

