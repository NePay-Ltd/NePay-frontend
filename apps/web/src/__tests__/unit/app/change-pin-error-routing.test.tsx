import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mocks = vi.hoisted(() => ({
    changePin: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
    setFlag: vi.fn(),
    setError: vi.fn(),
    submitted: null as null | ((data: Record<string, string>) => Promise<void>),
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
    useSearchParams: () => new URLSearchParams("mode=change"),
}));

vi.mock("@/lib/api-client", () => ({
    getTokens: vi.fn(() => ({ user: { id: "user-A" } })),
}));

vi.mock("@/lib/auth-context", () => ({
    useAuth: () => ({ user: { id: "user-A" } }),
}));

vi.mock("@/lib/customer-storage", () => ({
    setCustomerSessionFlag: mocks.setFlag,
}));

vi.mock("@/lib/queries/security", () => ({
    useChangePin: () => ({ mutateAsync: mocks.changePin, isPending: false }),
}));

vi.mock("@hookform/resolvers/zod", () => ({
    zodResolver: vi.fn(() => vi.fn()),
}));

vi.mock("react-hook-form", () => ({
    useForm: () => ({
        register: vi.fn(() => ({})),
        handleSubmit: (callback: (data: Record<string, string>) => Promise<void>) => {
            mocks.submitted = callback;
            return vi.fn();
        },
        setValue: vi.fn(),
        setError: mocks.setError,
        formState: { isSubmitted: false, errors: {} },
    }),
}));

vi.mock("sonner", () => ({
    toast: { error: mocks.toastError, success: mocks.toastSuccess },
}));

vi.mock("@/components/shared/button", () => ({
    Button: ({ children, ...props }: { children: React.ReactNode; type?: string }) =>
        React.createElement("button", { type: props.type ?? "button" }, children),
}));

vi.mock("@/components/shared/panel", () => ({
    Panel: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
    PanelBody: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

vi.mock("@/components/ui/input", () => ({
    Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => React.createElement("input", props),
}));

vi.mock("@/components/ui/label", () => ({
    Label: ({ children }: { children: React.ReactNode }) => React.createElement("label", null, children),
}));

import ChangePinPage from "@/app/(app)/security/change-pin/page";

let container: HTMLDivElement;
let root: Root | undefined;

async function renderPage() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
        root!.render(React.createElement(ChangePinPage));
    });
}

describe("A5 | change-PIN errors keep their own field", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.submitted = null;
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

    it("routes an unrelated error to toast, not the new-PIN field", async () => {
        mocks.changePin.mockRejectedValue({ response: { data: { code: "INTERNAL_ERROR", message: "Provider exploded" } } });
        await renderPage();

        await act(async () => {
            await mocks.submitted!({ currentPin: "9753", newPin: "8642", confirmPin: "8642" });
        });

        expect(mocks.toastError).toHaveBeenCalledWith("Provider exploded");
        expect(mocks.setError).not.toHaveBeenCalledWith("newPin", expect.anything());
    });

    it("keeps an explicit current-PIN failure on the current-PIN field", async () => {
        mocks.changePin.mockRejectedValue({
            response: { data: { code: "INVALID_CREDENTIALS", message: "Incorrect current PIN" } },
        });
        await renderPage();

        await act(async () => {
            await mocks.submitted!({ currentPin: "9753", newPin: "8642", confirmPin: "8642" });
        });

        expect(mocks.setError).toHaveBeenCalledWith("currentPin", {
            type: "manual",
            message: "Incorrect current PIN",
        });
        expect(mocks.toastError).not.toHaveBeenCalled();
    });
});
