import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mocks = vi.hoisted(() => ({
    user: null as { id: string } | null,
    isLoading: false,
    pathname: "/transfer",
    apiGet: vi.fn(),
    getTokens: vi.fn(),
    readFlag: vi.fn(),
    clearFlag: vi.fn(),
    push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
    usePathname: () => mocks.pathname,
    useRouter: () => ({ push: mocks.push }),
}));

vi.mock("@/lib/api-client", () => ({
    apiClient: { get: mocks.apiGet },
    getTokens: mocks.getTokens,
}));

vi.mock("@/lib/auth-context", () => ({
    useAuth: () => ({ user: mocks.user, isLoading: mocks.isLoading }),
}));

vi.mock("@/lib/customer-storage", () => ({
    readCustomerSessionFlag: mocks.readFlag,
    clearCustomerSessionFlag: mocks.clearFlag,
    setCustomerSessionFlag: vi.fn(),
    clearCustomerSessionFlags: vi.fn(),
}));

vi.mock("@/components/layout/sidebar", () => ({
    Sidebar: () => null,
    MobileSidebar: () => null,
}));

vi.mock("@/components/layout/top-bar", () => ({ TopBar: () => null }));
vi.mock("@/components/layout/bottom-nav", () => ({ BottomNav: () => null }));
vi.mock("@/components/layout/command-palette", () => ({ CommandPalette: () => null }));
vi.mock("@/components/notices/NoticeModal", () => ({ NoticeModal: () => null }));
vi.mock("@/components/notices/NoticeSocketListener", () => ({ NoticeSocketListener: () => null }));
vi.mock("@/components/notices/NoticeTicker", () => ({ NoticeTicker: () => null }));

vi.mock("@/components/ui/dialog", () => ({
    Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
        open ? React.createElement("div", { "data-testid": "pin-dialog" }, children) : null,
    DialogContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    DialogDescription: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    DialogHeader: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    DialogTitle: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

vi.mock("@/components/shared/button", () => ({
    Button: ({ children }: { children: React.ReactNode }) => React.createElement("button", null, children),
}));

import { TransactionPinSetupGate } from "@/components/layout/app-shell";

let container: HTMLDivElement;
let root: Root | undefined;

async function renderGate() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(React.createElement(TransactionPinSetupGate));
    });
}

async function rerenderGate() {
    await act(async () => {
        root!.render(React.createElement(TransactionPinSetupGate));
    });
}

function dialogIsOpen(): boolean {
    return !!container.querySelector('[data-testid="pin-dialog"]');
}

function signedIn(id: string) {
    mocks.user = { id };
    mocks.getTokens.mockReturnValue({ user: { id } });
}

describe("A5 | PIN setup gate has deterministic state", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.isLoading = false;
        mocks.pathname = "/transfer";
        mocks.readFlag.mockReturnValue(false);
        signedIn("user-A");
        mocks.apiGet.mockResolvedValue({ data: { data: { hasTransactionPin: false } } });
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

    it("opens only when hasTransactionPin is explicitly false", async () => {
        await renderGate();
        expect(dialogIsOpen()).toBe(true);
    });

    it("closes when hasTransactionPin is explicitly true", async () => {
        mocks.apiGet.mockResolvedValueOnce({ data: { data: { hasTransactionPin: false } } });
        await renderGate();
        expect(dialogIsOpen()).toBe(true);

        signedIn("user-B");
        mocks.apiGet.mockResolvedValueOnce({ data: { data: { hasTransactionPin: true } } });
        await rerenderGate();
        expect(dialogIsOpen()).toBe(false);
    });

    it.each([
        ["network error", () => Promise.reject(new Error("offline"))],
        ["500 response", () => Promise.reject({ response: { status: 500 } })],
    ])("closes an already-open dialog on a %s", async (_label, failure) => {
        mocks.apiGet.mockResolvedValueOnce({ data: { data: { hasTransactionPin: false } } });
        await renderGate();
        expect(dialogIsOpen()).toBe(true);

        signedIn("user-B");
        mocks.apiGet.mockImplementationOnce(failure);
        await rerenderGate();
        expect(dialogIsOpen()).toBe(false);
    });

    it("closes an already-open dialog when the user becomes null", async () => {
        mocks.apiGet.mockResolvedValueOnce({ data: { data: { hasTransactionPin: false } } });
        await renderGate();
        expect(dialogIsOpen()).toBe(true);

        mocks.user = null;
        await rerenderGate();
        expect(dialogIsOpen()).toBe(false);
    });

    it("does not let a cancelled request reopen the dialog", async () => {
        let resolveFirst!: (value: unknown) => void;
        const first = new Promise((resolve) => { resolveFirst = resolve; });
        let resolveSecond!: (value: unknown) => void;
        const second = new Promise((resolve) => { resolveSecond = resolve; });
        mocks.apiGet
            .mockImplementationOnce(() => first)
            .mockImplementationOnce(() => second);

        await renderGate();
        expect(dialogIsOpen()).toBe(false);

        signedIn("user-B");
        await rerenderGate();

        await act(async () => {
            resolveFirst({ data: { data: { hasTransactionPin: false } } });
            await Promise.resolve();
        });
        expect(dialogIsOpen()).toBe(false);

        await act(async () => {
            resolveSecond({ data: { data: { hasTransactionPin: false } } });
            await Promise.resolve();
        });
    });

    it("consumes a PIN flag owned by the token identity", async () => {
        mocks.user = null;
        mocks.getTokens.mockReturnValue({ user: { id: "token-user" } });
        mocks.readFlag.mockImplementation((_name: string, ownerId: string) => ownerId === "token-user");

        await renderGate();

        expect(mocks.readFlag).toHaveBeenCalledWith("pinJustSet", "token-user");
        expect(mocks.clearFlag).toHaveBeenCalledWith("pinJustSet", "token-user");
        expect(mocks.apiGet).not.toHaveBeenCalled();
        expect(dialogIsOpen()).toBe(false);
    });

    it("does not open for a malformed 200 response", async () => {
        mocks.apiGet.mockResolvedValueOnce({ data: { data: {} } });
        await renderGate();
        expect(dialogIsOpen()).toBe(false);
    });
});
