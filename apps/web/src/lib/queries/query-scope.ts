/**
 * Shared helpers for isolating customer-specific TanStack Query data.
 *
 * Query keys keep their existing resource prefix and gain a trailing
 * `["customer", userId]` segment. Existing `invalidateQueries({ queryKey: [...] })`
 * calls continue to match by partial prefix, but two accounts can never share
 * a cached response.
 *
 * Only customer-owned data is listed here. Global config/catalogue queries
 * (test mode, notices, service providers, banks, fee bands, crypto prices...)
 * deliberately stay unscoped.
 */

import type { Query, QueryClient } from "@tanstack/react-query";

const CUSTOMER_QUERY_PREFIXES: readonly (readonly string[])[] = [
    ["profile"],
    ["overview"],
    ["wallet"],
    ["transactions"],
    ["notifications"],
    ["bridge"],
    ["card"],
    ["gift-cards", "earnings"],
    ["gift-cards", "order"],
    ["gift-cards", "history"],
    ["kyc"],
    ["leaderboard"],
    ["pods"],
    ["referrals"],
    ["security"],
    ["crypto", "deposit-status"],
    ["crypto", "active-deposits"],
    ["flights", "recent"],
    ["flights", "booking"],
    ["services", "savedBillers"],
    ["services", "status"],
    ["transfer", "savedAccounts"],
    ["transfer", "status"],
    ["utilities", "quote"],
];

function startsWithPrefix(queryKey: readonly unknown[], prefix: readonly string[]): boolean {
    return prefix.every((segment, index) => queryKey[index] === segment);
}

export function isCustomerQueryKey(queryKey: readonly unknown[]): boolean {
    return CUSTOMER_QUERY_PREFIXES.some((prefix) => startsWithPrefix(queryKey, prefix));
}

/** Append the authenticated user to a customer query key. Unscoped keys are only used while signed out. */
export function scopeCustomerKey(
    userId: string | null | undefined,
    key: readonly unknown[],
): readonly unknown[] {
    return userId ? [...key, "customer", userId] : [...key];
}

/**
 * Cancel in-flight customer requests before removing their cache entries.
 * Cancelling matters: a response that lands after an account switch must not
 * repopulate the new account's cache under the old key.
 */
export async function clearCustomerQueries(queryClient: QueryClient): Promise<void> {
    const predicate = (query: Query) => isCustomerQueryKey(query.queryKey);
    await queryClient.cancelQueries({ predicate });
    queryClient.removeQueries({ predicate });
}
