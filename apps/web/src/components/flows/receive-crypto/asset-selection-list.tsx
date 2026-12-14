"use client";

import * as React from "react";
import { IconArrowLeft as ArrowLeft, IconChevronRight as ChevronRight } from "@/components/icons";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { useCryptoCurrencies, useCryptoPrices } from "@/lib/queries/crypto";
import { formatByCurrency } from "@/lib/format";
import { CoinGroup, groupByCoin, CurrencyAvatar, networkLabel } from "./shared";

interface AssetSelectionListProps {
    onSelectGroup: (group: CoinGroup) => void;
    onBack: () => void;
    isMobile?: boolean; // If true, shows back button and uses full height
}

export function AssetSelectionList({ onSelectGroup, onBack, isMobile = false }: AssetSelectionListProps) {
    const { data: currencies, isPending, isError, refetch } = useCryptoCurrencies();
    const { data: pricesData } = useCryptoPrices();

    const coinGroups = React.useMemo(
        () => groupByCoin(currencies ?? []).filter((g) => g.variants.some((v) => v.curated)),
        [currencies],
    );

    return (
        <div className={cn("mx-auto w-full", isMobile ? "pt-6" : "flex h-full flex-col")}>
            <div className={cn("mb-5 flex items-center gap-3", !isMobile && "px-6 pt-6")}>
                {isMobile && (
                    <button
                        onClick={onBack}
                        aria-label="Back"
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-white text-ink transition-colors hover:bg-gray-50 dark:bg-white/5 dark:hover:bg-white/10"
                    >
                        <ArrowLeft className="h-5 w-5" />
                    </button>
                )}
                <div className="min-w-0">
                    <h1 className="text-xl font-bold tracking-tight text-ink">Add money with crypto</h1>
                    <p className="text-sm font-medium text-muted">Choose the coin you want to send</p>
                </div>
            </div>

            <div className={cn("flex-1", !isMobile && "overflow-y-auto px-6 pb-6")}>
                {isPending ? (
                    <div className="flex justify-center py-12">
                        <Loader2 className="h-6 w-6 animate-spin text-violet-600" />
                    </div>
                ) : isError ? (
                    <div className="py-12 text-center">
                        <p className="text-sm font-semibold text-ink">We couldn&apos;t load the coins.</p>
                        <button onClick={() => refetch()} className="mt-2 text-sm font-semibold text-violet-600 dark:text-violet-400">
                            Try again
                        </button>
                    </div>
                ) : (
                    <div className="divide-y divide-border overflow-hidden rounded-3xl border border-border bg-white dark:bg-white/5">
                        {coinGroups.map((group) => {
                            const priceNgn = pricesData?.prices[group.coin];
                            const usdNgnRate = pricesData?.usdNgnRate;
                            // Prices come from the backend in NGN; shown here in dollars.
                            const priceUsd = priceNgn && usdNgnRate ? Number(priceNgn) / usdNgnRate : null;

                            return (
                                <button
                                    key={group.coin}
                                    onClick={() => onSelectGroup(group)}
                                    className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-violet-50/60 focus-visible:bg-violet-50 focus-visible:outline-none dark:hover:bg-white/5"
                                >
                                    <CurrencyAvatar currency={group.representative} className="h-11 w-11 shrink-0 text-lg" />
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-[15px] font-bold text-ink">{group.representative.name ?? group.coin}</p>
                                        <p className="truncate text-xs font-medium text-muted">
                                            {group.variants.length > 1
                                                ? `${group.coin}, ${group.variants.length} networks`
                                                : networkLabel(group.representative)}
                                        </p>
                                    </div>
                                    {priceUsd !== null && (
                                        <span className="shrink-0 text-sm font-semibold tabular-nums text-ink">
                                            {formatByCurrency(priceUsd, "USD")}
                                        </span>
                                    )}
                                    <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
