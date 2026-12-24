import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mocks = vi.hoisted(() => ({
    user: null as { id: string } | null,
    getTokens: vi.fn(),
    fetchRepeatTransfer: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));

vi.mock("sonner", () => ({
    toast: { error: mocks.toastError, success: mocks.toastSuccess },
}));

vi.mock("@/lib/cn", () => ({ cn: (...values: unknown[]) => values.filter(Boolean).join(" ") }));

vi.mock("@/lib/api-client", () => ({
    apiClient: { get: vi.fn(), post: vi.fn() },
    getTokens: mocks.getTokens,
}));

vi.mock("@/lib/auth-context", () => ({
    useAuth: () => ({ user: mocks.user }),
}));

vi.mock("@/lib/format", () => ({ formatNaira: (value: number) => `₦${value}` }));

vi.mock("@/lib/fees", () => ({
    feeFor: () => 0,
    maxSendable: () => 100_000,
}));

vi.mock("@/lib/receipt-config", () => ({ maskAccount: (value: string) => value }));

vi.mock("@tanstack/react-query", () => ({
    useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock("@/lib/queries/overview", () => ({
    overviewKeys: { all: ["overview"] },
    useOverviewSummary: () => ({ data: { balance: 100_000 } }),
}));

vi.mock("@/lib/queries/wallet", () => ({
    walletKeys: { balance: () => ["wallet", "balance"] },
}));

vi.mock("@/lib/queries/transactions", () => ({
    transactionKeys: { all: ["transactions"] },
}));

vi.mock("@/lib/queries/bridge", () => ({
    useBridgeExternalAccounts: () => ({ data: [], isPending: false }),
}));

vi.mock("@/lib/queries/transfer", () => ({
    useFees: () => ({ data: undefined }),
    useSavedBankAccounts: () => ({ data: [], isLoading: false }),
    useDeleteBankAccount: () => ({ mutate: vi.fn() }),
    useBankList: () => ({ data: [] }),
    useResolveBankAccount: () => ({
        mutate: vi.fn(),
        mutateAsync: vi.fn(),
        isPending: false,
    }),
    useSaveBankAccount: () => ({ mutate: vi.fn() }),
    useInitiateTransfer: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useTransferStatus: () => ({ data: undefined }),
    fetchRepeatTransfer: (...args: unknown[]) => mocks.fetchRepeatTransfer(...args),
}));

vi.mock("@/components/shared/require-kyc", () => ({
    RequireKyc: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

vi.mock("@/components/shared/button", () => ({
    Button: ({ children }: { children: React.ReactNode }) => React.createElement("button", null, children),
}));

vi.mock("@/components/shared/chip", () => ({
    Chip: ({ children }: { children: React.ReactNode }) => React.createElement("span", null, children),
}));

vi.mock("@/components/shared/panel", () => ({
    Panel: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    PanelHeader: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    PanelBody: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

vi.mock("@/components/shared/empty-state", () => ({
    EmptyState: () => null,
}));

vi.mock("@/components/shared/skeletons", () => ({
    Skeleton: () => React.createElement("div"),
}));

vi.mock("@/components/ui/input", () => ({
    Input: React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
        (props, ref) => React.createElement("input", { ...props, ref })
    ),
}));

vi.mock("@/components/ui/label", () => ({
    Label: ({ children }: { children: React.ReactNode }) => React.createElement("label", null, children),
}));

vi.mock("@/components/ui/popover", () => ({
    Popover: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    PopoverTrigger: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    PopoverContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

vi.mock("@/components/ui/dialog", () => ({
    Dialog: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    DialogTrigger: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    DialogContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    DialogTitle: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

vi.mock("@/components/ui/tabs", () => ({
    Tabs: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    TabsList: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    TabsTrigger: ({ children }: { children: React.ReactNode }) => React.createElement("button", null, children),
    TabsContent: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

vi.mock("@/components/shared/transaction-modal", () => ({
    TransactionModal: ({ state }: { state: string }) =>
        React.createElement("div", { "data-testid": "transaction-modal", "data-state": state }),
}));

vi.mock("@/components/ui/switch", () => ({
    Switch: () => React.createElement("input", { type: "checkbox" }),
}));

vi.mock("@/components/shared/confirm-remove-dialog", () => ({
    ConfirmRemoveDialog: () => null,
}));

vi.mock("@/components/shared/bridge-send-abroad", () => ({
    AddRecipientModal: () => null,
    SendForm: () => null,
}));

import TransferPage from "@/app/(app)/transfer/page";

const repeatPayloadA = {
    bankCode: "058",
    bankName: "Previous Bank",
    accountNumber: "0123456789",
    accountName: "Ada Obi",
    amount: "5000",
};

const repeatPayloadB = {
    bankCode: "044",
    bankName: "Next Bank",
    accountNumber: "0987654321",
    accountName: "Bola Eze",
    amount: "9000",
};

let container: HTMLDivElement;
let root: Root | undefined;

function setIdentity(id: string | null) {
    mocks.user = id ? { id } : null;
    mocks.getTokens.mockReturnValue(id ? { user: { id } } : null);
}

async function renderPage() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(React.createElement(TransferPage));
    });
}

async function rerenderPage() {
    await act(async () => {
        root!.render(React.createElement(TransferPage));
    });
}

function accountInput(): HTMLInputElement {
    return container.querySelector('input[placeholder="e.g. 0123456789"]') as HTMLInputElement;
}

function amountInput(): HTMLInputElement {
    return container.querySelector('input[placeholder="0.00"]') as HTMLInputElement;
}

function hasRepeatNote(): boolean {
    return container.textContent?.includes("Filled in from your past transfer") ?? false;
}

function hasOldRecipient(): boolean {
    return container.textContent?.includes("Previous Bank") ?? false;
}

describe("A4 | repeat-transfer state is reset on identity change", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Object.defineProperty(window, "matchMedia", {
            configurable: true,
            value: (query: string) => ({
                matches: false,
                media: query,
                onchange: null,
                addListener: vi.fn(),
                removeListener: vi.fn(),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                dispatchEvent: vi.fn(),
            }),
        });
        window.history.replaceState({}, "", "/transfer?repeat=entry-A");
        mocks.fetchRepeatTransfer.mockResolvedValue(repeatPayloadA);
        setIdentity("user-A");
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

    it("prefills recipient and amount for the requesting user", async () => {
        await renderPage();

        expect(accountInput().value).toBe("0123456789");
        expect(amountInput().value).toBe("5000");
        expect(hasRepeatNote()).toBe(true);
    });

    it("does not apply A's response when the identity changes before it resolves", async () => {
        let resolveA!: (value: typeof repeatPayloadA) => void;
        const pendingA = new Promise<typeof repeatPayloadA>((resolve) => { resolveA = resolve; });
        let resolveB!: (value: typeof repeatPayloadB) => void;
        const pendingB = new Promise<typeof repeatPayloadB>((resolve) => { resolveB = resolve; });
        mocks.fetchRepeatTransfer.mockImplementation((_id: string, options: { expectedUserId?: string }) =>
            options.expectedUserId === "user-A" ? pendingA : pendingB);

        await renderPage();
        expect(accountInput().value).toBe("");

        setIdentity("user-B");
        await rerenderPage();

        await act(async () => {
            resolveA(repeatPayloadA);
            await Promise.resolve();
        });

        expect(accountInput().value).toBe("");
        expect(amountInput().value).toBe("0");
        expect(hasRepeatNote()).toBe(false);
        expect(hasOldRecipient()).toBe(false);

        await act(async () => {
            resolveB(repeatPayloadB);
            await Promise.resolve();
        });
    });

    it("clears A's prefill when the identity changes", async () => {
        await renderPage();
        expect(accountInput().value).toBe("0123456789");

        mocks.fetchRepeatTransfer.mockImplementation((_id: string, options: { expectedUserId?: string }) =>
            Promise.resolve(options.expectedUserId === "user-B" ? repeatPayloadB : repeatPayloadA));
        setIdentity("user-B");
        await rerenderPage();

        expect(accountInput().value).toBe("0987654321");
        expect(hasOldRecipient()).toBe(false);
        expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it("does not show a toast when A's aborted request rejects after identity change", async () => {
        let rejectA!: (reason?: unknown) => void;
        const pendingA = new Promise<typeof repeatPayloadA>((_resolve, reject) => { rejectA = reject; });
        const pendingB = new Promise<typeof repeatPayloadB>(() => {});
        mocks.fetchRepeatTransfer.mockImplementation((_id: string, options: { expectedUserId?: string }) =>
            options.expectedUserId === "user-A" ? pendingA : pendingB);

        await renderPage();
        expect(accountInput().value).toBe("");

        setIdentity("user-B");
        await rerenderPage();

        await act(async () => {
            rejectA(new DOMException("aborted", "AbortError"));
            await Promise.resolve();
        });

        expect(mocks.toastError).not.toHaveBeenCalled();
        expect(accountInput().value).toBe("");
        expect(hasRepeatNote()).toBe(false);
    });

    it("keeps stale values away while B's request is pending, then applies only B's data", async () => {
        await renderPage();
        expect(accountInput().value).toBe("0123456789");

        let resolveB!: (value: typeof repeatPayloadB) => void;
        mocks.fetchRepeatTransfer.mockImplementation(() => new Promise<typeof repeatPayloadB>((resolve) => { resolveB = resolve; }));
        setIdentity("user-B");
        await rerenderPage();

        expect(accountInput().value).toBe("");
        expect(amountInput().value).toBe("0");
        expect(hasRepeatNote()).toBe(false);

        await act(async () => {
            resolveB(repeatPayloadB);
            await Promise.resolve();
        });

        expect(accountInput().value).toBe("0987654321");
        expect(amountInput().value).toBe("9000");
        expect(hasRepeatNote()).toBe(true);
        expect(hasOldRecipient()).toBe(false);
    });
});
