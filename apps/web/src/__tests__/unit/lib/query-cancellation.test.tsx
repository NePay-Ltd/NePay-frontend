import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { clearCustomerQueries } from "@/lib/queries/query-scope";
import { fetchRepeatTransfer } from "@/lib/queries/transfer";
import { useWalletBalance } from "@/lib/queries/wallet";

const mocks = vi.hoisted(() => ({ apiGet: vi.fn(), getTokens: vi.fn() }));

vi.mock("@/lib/api-client", () => ({
    apiClient: { get: mocks.apiGet },
    getTokens: mocks.getTokens,
}));

vi.mock("@/lib/auth-context", () => ({
    useAuth: () => ({ user: { id: "user-A" }, isLoading: false }),
}));

function Probe() {
    useWalletBalance();
    return null;
}

let container: HTMLDivElement;
let root: Root | undefined;
let queryClient: QueryClient;

beforeEach(() => {
    vi.resetAllMocks();
    mocks.getTokens.mockReturnValue({ user: { id: "user-A" } });
    container = document.createElement("div");
    document.body.appendChild(container);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
    if (root) {
        await act(async () => {
            root!.unmount();
        });
    }
    root = undefined;
    container?.remove();
});

describe("customer query HTTP cancellation", () => {
    it("P1 | forwards TanStack Query's signal into the axios GET and aborts it on an account switch", async () => {
        let resolveRequest!: (value: unknown) => void;
        mocks.apiGet.mockImplementation(() => new Promise((resolve) => { resolveRequest = resolve; }));

        root = createRoot(container);
        await act(async () => {
            root!.render(
                <QueryClientProvider client={queryClient}>
                    <Probe />
                </QueryClientProvider>,
            );
        });
        await act(async () => {
            await Promise.resolve();
        });

        expect(mocks.apiGet).toHaveBeenCalledWith(
            "/wallet",
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
        const signal = (mocks.apiGet.mock.calls[0][1] as { signal: AbortSignal }).signal;
        expect(signal.aborted).toBe(false);

        await clearCustomerQueries(queryClient);
        expect(signal.aborted).toBe(true);

        // Even if the network eventually answers, the cancelled query cannot repopulate the cache.
        await act(async () => {
            resolveRequest({ data: { data: { availableBalance: "999" } } });
        });
        expect(queryClient.getQueryData(["wallet", "balance", "customer", "user-A"])).toBeUndefined();
    });

    it("P2 | a repeat-transfer response after an account switch is aborted, not returned", async () => {
        let resolveRequest!: (value: unknown) => void;
        const previousAccount = {
            bankCode: "058",
            bankName: "Previous Account Bank",
            accountNumber: "0123456789",
            amount: "5000",
        };
        mocks.apiGet.mockImplementation(() => new Promise((resolve) => { resolveRequest = resolve; }));

        const controller = new AbortController();
        const result = fetchRepeatTransfer("ledger-entry-A", {
            signal: controller.signal,
            expectedUserId: "user-A",
        });

        expect(mocks.apiGet).toHaveBeenCalledWith(
            "/withdrawals/repeat/ledger-entry-A",
            { signal: controller.signal },
        );

        // Account switch: the transfer page effect cleans up and aborts.
        controller.abort();
        resolveRequest({ data: { data: previousAccount } });

        await expect(result).rejects.toMatchObject({ name: "AbortError" });
        expect(await result.then(() => true, () => false)).toBe(false);
    });

    it("P3 | a response arriving before effect cleanup still cannot cross an account switch", async () => {
        let resolveRequest!: (value: unknown) => void;
        const previousAccount = {
            bankCode: "058",
            bankName: "Previous Account Bank",
            accountNumber: "0123456789",
            amount: "5000",
        };
        mocks.apiGet.mockImplementation(() => new Promise((resolve) => { resolveRequest = resolve; }));

        const result = fetchRepeatTransfer("ledger-entry-A", { expectedUserId: "user-A" });

        // Synchronous identity change before React has run the effect cleanup.
        mocks.getTokens.mockReturnValue({ user: { id: "user-B" } });
        resolveRequest({ data: { data: previousAccount } });

        await expect(result).rejects.toMatchObject({ name: "AbortError" });
        expect(await result.then(() => true, () => false)).toBe(false);
    });
});
