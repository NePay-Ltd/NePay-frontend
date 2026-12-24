import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import type { ApiResponse } from "@/lib/types/api";
import { useCustomerQueryScope } from "./use-customer-query";

export interface LeaderboardEntry {
    rank: number;
    displayName: string;
    monthlyPoints: number;
    allTimePoints: number;
}

export interface LeaderboardSnapshot {
    periodKey: string;
    periodEndsAt: string;
    entries: LeaderboardEntry[];
    topTwenty: LeaderboardEntry[];
    currentUser: LeaderboardEntry | null;
}

export const leaderboardKeys = { current: ["leaderboard", "current"] as const };

export function useCurrentLeaderboard() {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useQuery<LeaderboardSnapshot>({
        queryKey: scope(leaderboardKeys.current),
        enabled: customerEnabled,
        queryFn: async ({ signal }) => {
            const response = await apiClient.get<ApiResponse<LeaderboardSnapshot>>("/leaderboard/current", { signal });
            return response.data.data;
        },
        refetchInterval: process.env.NODE_ENV === 'development' ? false : 3000,
        refetchOnWindowFocus: true,
    });
}
