const mocks = vi.hoisted(() => ({
    getTokens: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
    getTokens: mocks.getTokens,
}));

vi.mock("@/lib/auth-context", () => ({
    useAuth: () => ({ user: null }),
}));

vi.mock("@/lib/queries/security", () => ({
    useChangePin: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { resolvePinFlagOwner } from "@/lib/pin-identity";

describe("B7 | PIN flag account identity", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("prefers the committed React identity", () => {
        mocks.getTokens.mockReturnValue({ user: { id: "token-user" } });

        expect(resolvePinFlagOwner({ id: "committed-user" })).toBe("committed-user");
    });

    it("falls back to token identity when React identity is null", () => {
        mocks.getTokens.mockReturnValue({ user: { id: "token-user" } });

        expect(resolvePinFlagOwner(null)).toBe("token-user");
    });

    it("returns undefined when no identity is available", () => {
        mocks.getTokens.mockReturnValue(null);

        expect(resolvePinFlagOwner(null)).toBeUndefined();
    });
});
