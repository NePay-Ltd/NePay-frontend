import { act } from "react";
import { QueryClient } from "@tanstack/react-query";

import { clearCustomerQueries, isCustomerQueryKey, scopeCustomerKey } from "@/lib/queries/query-scope";
import {
    clearLegacyNotificationReadState,
    LEGACY_NOTIFICATION_READ_KEY,
    notificationReadKey,
} from "@/lib/queries/notifications";

describe("customer query scope", () => {
    it("P1 | scopes customer keys with the authenticated user id", () => {
        expect(scopeCustomerKey("user-A", ["wallet", "balance"])).toEqual([
            "wallet",
            "balance",
            "customer",
            "user-A",
        ]);
        expect(scopeCustomerKey(null, ["wallet", "balance"])).toEqual(["wallet", "balance"]);
    });

    it("P2 | classifies customer data without claiming public catalog/config data", () => {
        expect(isCustomerQueryKey(["wallet", "balance", "customer", "user-A"])).toBe(true);
        expect(isCustomerQueryKey(["gift-cards", "earnings", "customer", "user-A"])).toBe(true);
        expect(isCustomerQueryKey(["config", "test-mode"])).toBe(false);
        expect(isCustomerQueryKey(["gift-cards", "catalog"])).toBe(false);
    });

    it("P3 | cancels and removes customer queries but preserves public queries", async () => {
        const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false } },
        });
        const customerKey = scopeCustomerKey("user-A", ["wallet", "balance"]);
        const publicKey = ["config", "test-mode"];
        queryClient.setQueryData(publicKey, true);

        let resolveCustomer!: (value: string) => void;
        const fetchPromise = queryClient.fetchQuery({
            queryKey: customerKey,
            queryFn: ({ signal }) =>
                new Promise<string>((resolve, reject) => {
                    resolveCustomer = resolve;
                    signal?.addEventListener("abort", () => {
                        reject(new DOMException("Aborted", "AbortError"));
                    });
                }),
        });

        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(resolveCustomer).toBeTypeOf("function");

        await clearCustomerQueries(queryClient);

        // A response landing after the account switch must not repopulate the cache.
        resolveCustomer("previous account balance");
        await fetchPromise.catch(() => undefined);
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(queryClient.getQueryData(customerKey)).toBeUndefined();
        expect(queryClient.getQueryData(publicKey)).toBe(true);
    });

    it("P4 | namespaces local notification read state by user", () => {
        expect(notificationReadKey("user-A")).toBe("nepay-read-notifs:user-A");
        expect(notificationReadKey("user-B")).toBe("nepay-read-notifs:user-B");
        expect(notificationReadKey(null)).toBeNull();
    });

    it("P5 | retires the legacy global read key without touching per-user state", () => {
        localStorage.setItem(LEGACY_NOTIFICATION_READ_KEY, JSON.stringify(["legacy-only"]));
        localStorage.setItem("nepay-read-notifs:user-A", JSON.stringify(["user-A-1"]));
        localStorage.setItem("nepay-read-notifs:user-B", JSON.stringify(["user-B-1"]));

        clearLegacyNotificationReadState();

        expect(localStorage.getItem(LEGACY_NOTIFICATION_READ_KEY)).toBeNull();
        expect(localStorage.getItem("nepay-read-notifs:user-A")).toBe(JSON.stringify(["user-A-1"]));
        expect(localStorage.getItem("nepay-read-notifs:user-B")).toBe(JSON.stringify(["user-B-1"]));
    });
});
