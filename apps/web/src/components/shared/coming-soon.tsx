"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { IconClock as Clock, IconBell as Bell } from "@/components/icons";
import { BellRing, ArrowRight } from "lucide-react";;
import { Panel, PanelBody } from "@/components/shared/panel";
import { Button } from "@/components/shared/button";
import { cn } from "@/lib/cn";

export interface ComingSoonProps {
    title: string;
    description: string;
    icon: React.ElementType;
    timeframe?: string;
    // Waitlist integration
    isWaitlisted?: boolean;
    isWaitlisting?: boolean;
    onJoinWaitlist?: () => void;
    // Design
    glowColorHex?: string;
    // Optional illustration element to replace the static icon
    illustration?: React.ReactNode;
}

export function ComingSoon({
    title,
    description,
    icon: Icon,
    timeframe,
    isWaitlisted,
    isWaitlisting,
    onJoinWaitlist,
    glowColorHex = "rgba(124, 58, 237, 0.25)", // Default violet glow
    illustration,
}: ComingSoonProps) {
    const router = useRouter();

    return (
        <div className="flex w-full flex-col items-center justify-center px-2 py-3 sm:min-h-[75vh] sm:px-6 sm:py-12">
            <Panel className="w-full max-w-lg mx-auto text-center rounded-[24px] sm:rounded-[32px] border-2 border-white/60 dark:border-white/5 overflow-hidden relative shadow-[0_20px_50px_-12px_rgba(0,0,0,0.1)] bg-white/60 dark:bg-gray-900/60 backdrop-blur-2xl">
                
                {/* Ambient Radial Glow */}
                <div 
                    className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[150%] h-[150%] -z-10 animate-[pulse_6s_ease-in-out_infinite]"
                    style={{ background: `radial-gradient(circle, ${glowColorHex} 0%, transparent 60%)` }}
                />
                
                <PanelBody className="relative z-10 flex flex-col items-center p-5 pb-6 pt-6 sm:p-14">
                    
                    {/* Visual Area */}
                    <div className="relative mb-4 flex w-full justify-center sm:mb-10">
                        {illustration ? (
                            illustration
                        ) : (
                            <div className="relative group">
                                {/* Soft pulsing rings */}
                                <div className="absolute inset-0 rounded-full bg-current opacity-20 animate-[ping_3s_cubic-bezier(0,0,0.2,1)_infinite]" style={{ color: glowColorHex }} />
                                <div className="absolute inset-[-15px] rounded-full bg-current opacity-10 animate-[ping_3s_cubic-bezier(0,0,0.2,1)_infinite_1s]" style={{ color: glowColorHex }} />
                                
                                <div className="w-28 h-28 sm:w-32 sm:h-32 rounded-full flex items-center justify-center relative shadow-xl shadow-black/5 bg-white dark:bg-gray-950 border-4 border-white/50 dark:border-white/10">
                                    <Icon className="w-12 h-12 sm:w-16 sm:h-16 relative z-10 transition-transform group-hover:scale-110 duration-500 text-ink dark:text-white" strokeWidth={1.5} />
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Timeframe Badge */}
                    <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-border bg-white/80 px-4 py-1.5 shadow-sm backdrop-blur-md dark:bg-gray-800/80 sm:mb-6 sm:py-2">
                        <Clock className="w-4 h-4 text-muted" />
                        <span className="text-xs font-black tracking-widest uppercase text-muted">
                            {timeframe || "Coming Soon"}
                        </span>
                    </div>

                    <h1 className="mb-2 text-2xl font-black tracking-tight text-ink sm:mb-4 sm:text-4xl">
                        {title}
                    </h1>
                    
                    <p className="mb-5 max-w-sm text-sm font-medium leading-relaxed text-muted sm:mb-10 sm:text-lg">
                        {description}
                    </p>

                    <div className="flex w-full flex-col gap-2 sm:gap-3">
                        {onJoinWaitlist && (
                            <Button 
                                variant={isWaitlisted ? "quiet" : "primary"}
                                size="lg"
                                fullWidth
                                className={cn(
                                    "flex h-12 items-center justify-center gap-2.5 rounded-xl text-[14px] font-bold shadow-lg transition-all duration-300 sm:h-14 sm:rounded-2xl sm:text-base",
                                    isWaitlisted 
                                        ? "bg-green-50 text-green-700 hover:bg-green-100 dark:bg-green-900/30 dark:text-green-400 shadow-none ring-1 ring-inset ring-green-500/20" 
                                        : "bg-ink text-white hover:bg-gray-800 dark:bg-trueWhite dark:text-trueInk dark:hover:bg-trueWhite/90 shadow-black/10 hover:-translate-y-0.5"
                                )}
                                onClick={onJoinWaitlist}
                                disabled={isWaitlisted || isWaitlisting}
                                loading={isWaitlisting}
                            >
                                {isWaitlisted ? (
                                    <>
                                        <BellRing className="h-[18px] w-[18px] sm:h-5 sm:w-5" />
                                        You&apos;re on the waitlist!
                                    </>
                                ) : (
                                    <>
                                        <Bell className="h-[18px] w-[18px] sm:h-5 sm:w-5" />
                                        Notify me when this launches
                                    </>
                                )}
                            </Button>
                        )}

                        <Button 
                            variant="quiet" 
                            size="lg" 
                            fullWidth
                            className="flex h-12 items-center justify-center gap-2.5 rounded-xl text-[14px] font-bold transition-colors hover:bg-white/50 sm:h-14 sm:rounded-2xl sm:text-base dark:hover:bg-white/5"
                            onClick={() => router.push("/services")}
                        >
                            Explore other services
                            <ArrowRight className="h-4 w-4" />
                        </Button>
                    </div>
                </PanelBody>
            </Panel>
        </div>
    );
}
