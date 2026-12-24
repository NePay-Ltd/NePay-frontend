"use client";

import * as React from "react";
import { IconArrowLeft as ArrowLeft, IconChevronRight as ChevronRight } from "@/components/icons";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { CoinGroup, CurrencyAvatar, networkLabel } from "./shared";

interface NetworkSelectionListProps {
    coinGroup: CoinGroup | null;
    onSelectNetwork: (code: string) => void;
    onBack: () => void;
    isMobile?: boolean;
}

export function NetworkSelectionList({ coinGroup, onSelectNetwork, onBack, isMobile = false }: NetworkSelectionListProps) {
    if (!coinGroup) {
        return (
            <div className="flex h-full flex-col items-center justify-center p-12">
                <Loader2 className="h-6 w-6 animate-spin text-violet-600" />
            </div>
        );
    }

    return (
        <div className={cn("mx-auto w-full", isMobile ? "pt-4" : "flex h-full flex-col")}>
            <div className={cn("mb-5 flex items-center gap-3", !isMobile && "px-6 pt-6")}>
                <button
                    onClick={onBack}
                    aria-label="Back"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-white text-ink transition-colors hover:bg-gray-50 dark:bg-white/5 dark:hover:bg-white/10"
                >
                    <ArrowLeft className="h-5 w-5" />
                </button>
                <CurrencyAvatar currency={coinGroup.representative} className="h-10 w-10 shrink-0 text-base" />
                <div className="min-w-0 flex-1">
                    <h1 className="truncate text-xl font-bold tracking-tight text-ink">{coinGroup.coin}</h1>
                    <p className="truncate text-sm font-medium text-muted">Choose the network you will send on</p>
                </div>
            </div>

            <div className={cn("flex-1", !isMobile && "overflow-y-auto px-6 pb-6")}>
                <div className="divide-y divide-border overflow-hidden rounded-3xl border border-border bg-white dark:bg-white/5">
                    {coinGroup.variants.map((currency) => (
                        <button
                            key={currency.code}
                            onClick={() => onSelectNetwork(currency.code)}
                            className="flex w-full items-center gap-3 px-4 py-4 text-left transition-colors hover:bg-violet-50/60 focus-visible:bg-violet-50 focus-visible:outline-none dark:hover:bg-white/5"
                        >
                            <span className="min-w-0 flex-1 truncate text-[15px] font-bold text-ink">{networkLabel(currency)}</span>
                            {currency.recommended && (
                                <span className="shrink-0 rounded-full bg-violet-100 px-2.5 py-0.5 text-[11px] font-bold text-violet-700 dark:bg-violet-900/40 dark:text-violet-300">
                                    Recommended
                                </span>
                            )}
                            <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
                        </button>
                    ))}
                </div>
            </div>
        </div>
    );
}
