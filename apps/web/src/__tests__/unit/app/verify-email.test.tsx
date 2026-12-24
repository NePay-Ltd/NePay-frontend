import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import VerifyEmailPage from "@/app/(auth)/verify-email/page";

const mocks = vi.hoisted(() => ({
    email: null as string | null,
    // Stable identity: an inline object here would change on every render and
    // send the page's `[email, router]` effect into an infinite loop.
    router: { replace: vi.fn(), push: vi.fn() },
    finalizeLogin: vi.fn(),
    toastError: vi.fn(),
    onVerifySuccess: null as (() => void | Promise<void>) | null,
}));

vi.mock("next/navigation", () => ({
    useRouter: () => mocks.router,
    useSearchParams: () => ({ get: (key: string) => (key === "email" ? mocks.email : null) }),
}));

vi.mock("@/lib/auth-context", () => ({
    useAuth: () => ({ finalizeLogin: mocks.finalizeLogin }),
}));

vi.mock("sonner", () => ({
    toast: { error: mocks.toastError, info: vi.fn(), success: vi.fn() },
}));

vi.mock("@/components/auth/RegisterStepThree", () => ({
    RegisterStepThree: ({ email, onVerifySuccess }: { email: string; onVerifySuccess: () => void | Promise<void> }) => {
        mocks.onVerifySuccess = onVerifySuccess;
        return (
            <div data-testid="verify-step">
                {email}
                <button onClick={() => void onVerifySuccess()}>verify</button>
            </div>
        );
    },
}));

function pendingTokens(email: string) {
    return {
        accessToken: "access",
        refreshToken: "refresh",
        tokenType: "Bearer" as const,
        expiresIn: 3600,
        user: {
            id: "user-A",
            firstName: "Pending",
            lastName: "User",
            email,
            username: "pending-user",
            phoneNumber: "08000000000",
            role: "USER",
            preferredCurrency: "NGN",
            referralCode: "REF-PENDING",
            kycVerified: true,
            emailVerified: false,
            emailReceipts: true,
            phoneVerified: true,
            createdAt: "2026-01-01T00:00:00.000Z",
        },
    };
}

let container: HTMLDivElement;
let root: Root | undefined;

async function renderPage() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(<VerifyEmailPage />);
    });
}

describe("/verify-email pending token ownership", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        sessionStorage.clear();
        mocks.email = null;
        mocks.onVerifySuccess = null;
        mocks.finalizeLogin.mockResolvedValue(undefined);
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

    it("P1 | rejects and clears a pending token for a different email", async () => {
        mocks.email = "b@example.com";
        sessionStorage.setItem("pending_verification_tokens", JSON.stringify(pendingTokens("a@example.com")));

        await renderPage();

        expect(sessionStorage.getItem("pending_verification_tokens")).toBeNull();
        expect(mocks.router.replace).toHaveBeenCalledWith("/login");
        expect(mocks.toastError).toHaveBeenCalled();
        expect(mocks.finalizeLogin).not.toHaveBeenCalled();
    });

    it("P2 | clears malformed pending state instead of rendering it", async () => {
        mocks.email = "a@example.com";
        sessionStorage.setItem("pending_verification_tokens", "not-json");

        await renderPage();

        expect(sessionStorage.getItem("pending_verification_tokens")).toBeNull();
        expect(mocks.router.replace).toHaveBeenCalledWith("/login");
        expect(mocks.finalizeLogin).not.toHaveBeenCalled();
    });

    it("P3 | finalizes only a token whose email matches the URL", async () => {
        const tokens = pendingTokens("a@example.com");
        mocks.email = "A@example.com";
        sessionStorage.setItem("pending_verification_tokens", JSON.stringify(tokens));

        await renderPage();

        expect(container.querySelector('[data-testid="verify-step"]')).not.toBeNull();
        expect(mocks.router.replace).not.toHaveBeenCalled();
        expect(sessionStorage.getItem("pending_verification_tokens")).toBe(JSON.stringify(tokens));

        await act(async () => {
            container.querySelector("button")!.click();
            await Promise.resolve();
        });

        expect(sessionStorage.getItem("pending_verification_tokens")).toBeNull();
        expect(mocks.finalizeLogin).toHaveBeenCalledWith(tokens, {
            revalidate: true,
            expectedEmail: "A@example.com",
        });
    });

    it("P4 | an abandoned verification attempt redirects to login", async () => {
        mocks.email = "a@example.com";

        await renderPage();

        expect(mocks.router.replace).toHaveBeenCalledWith("/login");
        expect(container.querySelector('[data-testid="verify-step"]')).toBeNull();
    });
});
