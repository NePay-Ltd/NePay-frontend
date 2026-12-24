import {
    clearCustomerSessionFlag,
    clearCustomerSessionFlags,
    readCustomerSessionFlag,
    setCustomerSessionFlag,
} from "@/lib/customer-storage";

beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("per-customer session flags", () => {
    it("S1 | a flag set for one account is invisible to another", () => {
        setCustomerSessionFlag("pinJustSet", "user-A");

        expect(readCustomerSessionFlag("pinJustSet", "user-A")).toBe(true);
        expect(readCustomerSessionFlag("pinJustSet", "user-B")).toBe(false);

        clearCustomerSessionFlag("pinJustSet", "user-A");
        expect(readCustomerSessionFlag("pinJustSet", "user-A")).toBe(false);
        expect(sessionStorage.getItem("pinJustSet:user-B")).toBeNull();
    });

    it("S2 | the old shared key is retired instead of being inherited", () => {
        sessionStorage.setItem("pinJustSet", "1");
        sessionStorage.setItem("nepay-tier-cap-notice-dismissed", "1");

        expect(readCustomerSessionFlag("pinJustSet", "user-A")).toBe(false);
        expect(readCustomerSessionFlag("nepay-tier-cap-notice-dismissed", "user-A")).toBe(false);
        expect(sessionStorage.getItem("pinJustSet")).toBeNull();
        expect(sessionStorage.getItem("nepay-tier-cap-notice-dismissed")).toBeNull();
    });

    it("S3 | logout cleanup removes only the departing account's temporary flags", () => {
        setCustomerSessionFlag("pinJustSet", "user-A");
        setCustomerSessionFlag("nepay-tier-cap-notice-dismissed", "user-A");
        setCustomerSessionFlag("pinJustSet", "user-B");
        sessionStorage.setItem("nepay-theme", "dark");

        clearCustomerSessionFlags("user-A");

        expect(readCustomerSessionFlag("pinJustSet", "user-A")).toBe(false);
        expect(readCustomerSessionFlag("nepay-tier-cap-notice-dismissed", "user-A")).toBe(false);
        expect(readCustomerSessionFlag("pinJustSet", "user-B")).toBe(true);
        expect(sessionStorage.getItem("nepay-theme")).toBe("dark");
    });

    it("S4 | blocked session storage fails closed instead of throwing", () => {
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
        vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked"); });

        expect(() => setCustomerSessionFlag("pinJustSet", "user-A")).not.toThrow();
        expect(readCustomerSessionFlag("pinJustSet", "user-A")).toBe(false);
        expect(() => clearCustomerSessionFlags("user-A")).not.toThrow();
    });
});
