"use client";

import * as React from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Button } from "@/components/shared/button";
import { formatNaira } from "@/lib/format";

interface StickyPayBarProps {
    visible: boolean;
    summaryText: string;
    amount: number;
    buttonText?: string;
    onPay: () => void;
    disabled?: boolean;
    loading?: boolean;
    /** What the customer saves on this purchase; shown under the amount when above zero. */
    saving?: number;
}

export function StickyPayBar({ 
    visible, 
    summaryText, 
    amount, 
    buttonText = "Pay", 
    onPay, 
    disabled, 
    loading,
    saving,
}: StickyPayBarProps) {
    const barRef = React.useRef<HTMLDivElement>(null);

    // The shared shell reserves bottom space from this value (alongside the
    // bottom nav height). Measure the real bar instead of hard-coding clearance
    // on every page: the saving line, safe area and text wrapping all change it.
    React.useEffect(() => {
        const bar = barRef.current;
        if (!bar || !visible) {
            document.documentElement.style.removeProperty("--sticky-pay-bar-height");
            return;
        }

        const publishHeight = () => {
            document.documentElement.style.setProperty(
                "--sticky-pay-bar-height",
                `${bar.getBoundingClientRect().height}px`,
            );
        };

        publishHeight();
        const observer = new ResizeObserver(publishHeight);
        observer.observe(bar);

        return () => {
            observer.disconnect();
            document.documentElement.style.removeProperty("--sticky-pay-bar-height");
        };
    }, [visible]);

    return (
        <AnimatePresence>
            {visible && (
                <motion.div
                    ref={barRef}
                    initial={{ y: 100, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: 100, opacity: 0 }}
                    transition={{ type: "spring", stiffness: 400, damping: 30 }}
                    /*
                     * Fixed positioning ignores the shell's lg:pl-sidebar padding, so
                     * left-0 here would paint the bar over the desktop sidebar (which
                     * sits at z-30). Start it at the same gutter as the content and let
                     * left/right size it, rather than forcing w-full across the viewport.
                     */
                    className="fixed bottom-0 left-0 right-0 z-40 px-4 pb-safe sm:px-8 sm:py-6 lg:left-sidebar bg-white dark:bg-[#121212] border-t border-border py-4 shadow-[0_-8px_30px_rgba(0,0,0,0.04)]"
                >
                    <div className="mx-auto max-w-xl flex items-center justify-between gap-4">
                        <div className="flex flex-col min-w-0 flex-1">
                            <span className="text-[13px] font-medium text-muted truncate">{summaryText}</span>
                            <span className="text-xl sm:text-2xl font-black text-ink tracking-tight tabular-nums">
                                {formatNaira(amount)}
                            </span>
                            {!!saving && saving > 0 && (
                                <span className="text-xs font-semibold text-violet-700">You save {formatNaira(saving)}</span>
                            )}
                        </div>
                        <div className="flex-shrink-0 w-32 sm:w-40">
                            <Button
                                onClick={onPay}
                                disabled={disabled || loading}
                                variant="primary"
                                fullWidth
                                className="h-12 sm:h-14 rounded-2xl font-bold shadow-md shadow-violet-500/20 text-[15px] sm:text-base transition-transform active:scale-95"
                            >
                                {loading ? "Processing..." : buttonText}
                            </Button>
                        </div>
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
}
