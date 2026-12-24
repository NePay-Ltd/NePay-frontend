const mocks = vi.hoisted(() => ({
    useQuery: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
    useQuery: (options: unknown) => {
        mocks.useQuery(options);
        return { data: undefined };
    },
    useMutation: vi.fn(),
    useQueryClient: vi.fn(),
}));

vi.mock("@/lib/queries/use-customer-query", () => ({
    useCustomerQueryScope: () => ({
        scope: (key: unknown) => key,
        customerEnabled: true,
    }),
}));

vi.mock("@/lib/api-client", () => ({
    apiClient: { get: vi.fn() },
    getTokens: vi.fn(),
}));

import { useTransferStatus } from "@/lib/queries/transfer";

function refetchIntervalFor(status: unknown): number | false {
    useTransferStatus("withdrawal-1");
    const options = mocks.useQuery.mock.calls[0][0] as {
        refetchInterval: (query: { state: { data?: { status?: unknown } } }) => number | false;
    };
    return options.refetchInterval({ state: { data: status === undefined ? undefined : { status } } });
}

describe("A10 | transfer status polling stops only at terminal status", () => {
    beforeEach(() => {
        mocks.useQuery.mockClear();
    });

    it("continues polling when there is no status yet", () => {
        expect(refetchIntervalFor(undefined)).toBe(3000);
    });

    it("continues polling while PROCESSING", () => {
        expect(refetchIntervalFor("PROCESSING")).toBe(3000);
    });

    it("stops polling on COMPLETED", () => {
        expect(refetchIntervalFor("COMPLETED")).toBe(false);
    });

    it("stops polling on FAILED", () => {
        expect(refetchIntervalFor("FAILED")).toBe(false);
    });

    it("does not stop polling for an unrecognized future status", () => {
        expect(refetchIntervalFor("SOME_FUTURE_STATUS")).toBe(3000);
    });
});
