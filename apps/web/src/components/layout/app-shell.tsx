"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";

import { Sidebar, MobileSidebar } from "@/components/layout/sidebar";
import { TopBar } from "@/components/layout/top-bar";
import { BottomNav } from "@/components/layout/bottom-nav";
import { CommandPalette } from "@/components/layout/command-palette";
import { NoticeModal } from "@/components/notices/NoticeModal";
import { NoticeSocketListener } from "@/components/notices/NoticeSocketListener";
import { NoticeTicker } from "@/components/notices/NoticeTicker";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/shared/button";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { clearCustomerSessionFlag, readCustomerSessionFlag } from "@/lib/customer-storage";
import { resolvePinFlagOwner } from "@/lib/pin-identity";
import type { ApiResponse } from "@/lib/types/api";

export interface AppShellProps {
    children: React.ReactNode;
}

/** Also reused by NoticeModal — the same "mid-sensitive-input" routes that shouldn't be interrupted by a PIN dialog shouldn't be interrupted by a notice popup either. */
export function isProtectedPinRoute(pathname: string) {
    const moneyRoutes = [
        "/transfer",
        "/services/airtime",
        "/services/data",
        "/services/electricity",
        "/services/education",
        "/services/tv",
        "/gift-cards",
    ];

    return moneyRoutes.some((route) => pathname === route || pathname.startsWith(route));
}

export function TransactionPinSetupGate() {
    const router = useRouter();
    const pathname = usePathname();
    const { user, isLoading } = useAuth();
    const [open, setOpen] = React.useState(false);

    React.useEffect(() => {
        const ownerId = resolvePinFlagOwner(user);

        if (isLoading || (!user && !ownerId)) {
            setOpen(false);
            return;
        }

        // Check if this account just set the PIN - if so, consume the one-shot
        // flag and don't show the dialog.
        if (ownerId && readCustomerSessionFlag("pinJustSet", ownerId)) {
            clearCustomerSessionFlag("pinJustSet", ownerId);
            setOpen(false);
            return;
        }

        if (!user) {
            setOpen(false);
            return;
        }

        const ignoredRoutes = ["/security", "/security/change-pin", "/login", "/register"];
        if (ignoredRoutes.some((route) => pathname === route || pathname.startsWith(route))) {
            setOpen(false);
            return;
        }

        if (!isProtectedPinRoute(pathname)) {
            setOpen(false);
            return;
        }

        // No route or identity state should leave a previous dialog visible.
        setOpen(false);
        let cancelled = false;

        const checkPinSetup = async () => {
            try {
                const res = await apiClient.get<ApiResponse<{ hasTransactionPin?: boolean; pinSet?: boolean }>>("/security/pin-status");
                const hasPin = res.data.data?.hasTransactionPin ?? res.data.data?.pinSet;

                if (!cancelled) {
                    // Only an explicit false means "no PIN"; malformed/unknown
                    // responses must not open the gate.
                    setOpen(hasPin === false);
                }
            } catch {
                // A failed status check is unknown, not proof that setup is due.
                if (!cancelled) {
                    setOpen(false);
                }
            }
        };

        checkPinSetup();

        return () => {
            cancelled = true;
        };
    }, [isLoading, pathname, user]);

    return (
        <Dialog open={open} onOpenChange={(nextOpen) => setOpen(nextOpen)}>
            <DialogContent className="sm:max-w-md bg-[#10151f] border border-trueWhite/10 text-trueWhite shadow-2xl">
                <DialogHeader>
                    <DialogTitle className="text-2xl font-bold text-trueWhite">Set your transaction PIN</DialogTitle>
                    <DialogDescription className="text-sm text-slate-300">
                        You need to create a 4-digit payment PIN before you can transfer or make wallet payments.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4 pt-2">
                    <div className="rounded-2xl border border-violet-500/30 bg-violet-500/10 p-4 text-sm text-violet-100">
                        This keeps your funds protected and is required for all payment actions.
                    </div>

                    <div className="flex flex-col gap-3 sm:flex-row-reverse">
                        <Button
                            variant="primary"
                            fullWidth
                            onClick={() => {
                                setOpen(false);
                                router.push("/security/change-pin?mode=setup");
                            }}
                        >
                            Set PIN now
                        </Button>
                        <Button
                            variant="ghost"
                            fullWidth
                            onClick={() => setOpen(false)}
                            className="border border-trueWhite/10 bg-transparent text-trueWhite hover:bg-trueWhite/5"
                        >
                            Later
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

export function AppShell({ children }: { children: React.ReactNode }) {
    return (
        <React.Fragment>
            <Sidebar />
            <MobileSidebar />
            <TransactionPinSetupGate />
            <NoticeSocketListener />
            <NoticeModal />

            <div className="flex min-h-screen flex-col lg:pl-sidebar">
                <div className="sticky top-0 z-20">
                    <NoticeTicker />
                    <TopBar />
                </div>
                {/*
                  Reserve space for whichever bottom overlay is present instead of
                  letting each page hard-code its own clearance. BottomNav reports
                  its own height; StickyPayBar reports its own (safe-area included).
                  max() keeps the two mutually exclusive overlays from stacking.
                */}
                <main
                    className="flex-1 px-4 pt-5 lg:px-8 lg:pt-8"
                    style={{
                        paddingBottom:
                            "calc(max(var(--bottom-nav-height, 0px) + env(safe-area-inset-bottom, 0px), var(--sticky-pay-bar-height, 0px)) + 32px)",
                    }}
                >
                    <div className="mx-auto max-w-7xl">{children}</div>
                </main>
            </div>

            <BottomNav />
            <CommandPalette />
        </React.Fragment>
    );
}
