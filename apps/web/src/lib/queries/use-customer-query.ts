/** User-scoped query helpers for customer-facing hooks. */

import { useAuth } from "@/lib/auth-context";
import { scopeCustomerKey } from "./query-scope";

export function useCustomerQueryScope() {
    const { user, isLoading } = useAuth();
    const userId = user?.id ?? null;

    return {
        userId,
        /** Queries stay disabled until the authenticated identity is authoritative. */
        customerEnabled: !!userId && !isLoading,
        scope: (key: readonly unknown[]) => scopeCustomerKey(userId, key),
    };
}
