import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowRight,
  Bell,
  CheckCircle2,
  ChevronDown,
  Circle,
  Compass,
  HelpCircle,
  Lock,
  LogOut,
  Menu,
  Search,
  Settings,
  Sparkles,
  User,
} from 'lucide-react';
import { useBrainWise } from '../../context/BrainWiseContext';
import { computeNextBestMove, getFeatureLockState } from '../../utils/logic';
import { getTourForRoute } from '../../utils/tourGuides';
import type { AppRoute } from '../../types/brainwise';
import { BW_EASE } from '../motion/LiquidMotion';
import { Breadcrumbs } from './Breadcrumbs';
import { apiClient } from '../../services/apiClient';

interface MarketWatchAlert {
  notificationId: string;
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
}

export const Header: React.FC<{
  onOpenMobileNav: () => void;
  onOpenNotifications: () => void;
  onOpenStrategist?: () => void;
  onStartTour?: () => void;
}> = ({ onOpenMobileNav, onOpenNotifications, onOpenStrategist, onStartTour }) => {
  const { state, navigate, logout, setGlobalSearchOpen } = useBrainWise();
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [journeyMenuOpen, setJourneyMenuOpen] = useState(false);
  const [marketAlertsOpen, setMarketAlertsOpen] = useState(false);
  const [marketNotifications, setMarketNotifications] = useState<MarketWatchAlert[]>([]);
  const reduced = useReducedMotion();

  useEffect(() => {
    let cancelled = false;
    const wsId = state.activeWorkspaceId;
    if (
      !wsId ||
      state.isDemoWorkspace ||
      state.isExampleWorkspace ||
      !apiClient.getAuthTokenSync()
    ) {
      setMarketNotifications([]);
      return;
    }

    apiClient
      .getMarketWatchNotifications(wsId)
      .then((items) => {
        if (!cancelled && Array.isArray(items)) {
          setMarketNotifications(items);
        }
      })
      .catch(() => {
        // Non-blocking header hydration
      });

    return () => {
      cancelled = true;
    };
  }, [state.activeWorkspaceId, state.isDemoWorkspace, state.isExampleWorkspace]);

  const handleMarkMarketAlertRead = async (notificationId: string) => {
    const wsId = state.activeWorkspaceId;
    if (!wsId) return;
    setMarketNotifications((prev) =>
      prev.map((n) => (n.notificationId === notificationId ? { ...n, read: true } : n))
    );
    try {
      await apiClient.markMarketWatchNotificationRead(wsId, notificationId);
    } catch {
      // Keep optimistic state if network transiently fails
    }
  };

  const nextMove = useMemo(() => computeNextBestMove(state), [state]);

  useEffect(() => {
    if (!profileMenuOpen && !journeyMenuOpen && !marketAlertsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProfileMenuOpen(false);
        setJourneyMenuOpen(false);
        setMarketAlertsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [profileMenuOpen, journeyMenuOpen, marketAlertsOpen]);

  const marketUnreadCount = marketNotifications.filter((n) => !n.read).length;
  const unreadCount = state.notifications.filter((n) => !n.read).length + marketUnreadCount;

  return (
    <header
      data-frosted-nav="header"
      className="sticky top-0 z-30 h-16 bg-[#FAFAF9] border-b border-[#E6E6E2] px-5 sm:px-8 lg:px-12 flex items-center justify-between gap-4"
    >
      <div className="flex items-center gap-3 min-w-0 flex-1 overflow-hidden">
        <button
          type="button"
          onClick={onOpenMobileNav}
          aria-label="Open navigation menu"
          className="lg:hidden p-2 -ml-2 rounded-full text-[#171717] hover:bg-[#EFEFEB] shrink-0 cursor-pointer transition-colors focus-ring"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="min-w-0 flex-1 overflow-hidden">
          <Breadcrumbs />
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {onStartTour && getTourForRoute(state.currentRoute as AppRoute) && (
          <button
            type="button"
            onClick={onStartTour}
            aria-label="Replay page walkthrough tour"
            title="Show interactive step-by-step guide for this screen"
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FFFFFF] hover:bg-[#FFFBF7] border border-[#EAEAE5] hover:border-[#FED7AA] text-[11px] font-medium text-[#5C5C58] hover:text-[#C44D00] shadow-2xs cursor-pointer transition-colors"
          >
            <Compass className="w-3 h-3 text-[#FF7417]" />
            <span>Guide</span>
          </button>
        )}

        {/* Interactive Journey Stage Checklist Pill */}
        <div className="relative hidden md:block">
          <button
            type="button"
            data-tour="header-journey"
            onClick={() => setJourneyMenuOpen((o) => !o)}
            aria-expanded={journeyMenuOpen}
            aria-label="Open 6-step founder journey checklist"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FFFFFF] hover:bg-[#FFFBF7] border border-[#EAEAE5] hover:border-[#FFD0B3] text-xs font-semibold text-[#171717] shadow-2xs cursor-pointer transition-colors"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[#FF7417]" />
            <span className="text-[11px] text-[#686864] font-medium">Journey:</span>
            <span className="text-[11px] font-bold text-[#FF7417] font-mono-num">
              {nextMove.completedCount}/{nextMove.totalSteps}
            </span>
            <ChevronDown className="w-3 h-3 text-[#858585]" />
          </button>

          <AnimatePresence>
            {journeyMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  aria-hidden="true"
                  onClick={() => setJourneyMenuOpen(false)}
                />
                <motion.div
                  initial={reduced ? false : { opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={reduced ? undefined : { opacity: 0, y: 4, scale: 0.98 }}
                  transition={{ duration: 0.16, ease: BW_EASE }}
                  className="absolute right-0 mt-2 w-80 bg-[#FFFFFF] border border-[#E6E6E2] rounded-[14px] shadow-xl z-40 p-3 space-y-2.5"
                >
                  <div className="flex items-center justify-between px-1 pb-2 border-b border-[#EFEFEB]">
                    <div>
                      <div className="text-[10px] font-mono-num uppercase tracking-wider text-[#C44D00] font-semibold">
                        Guided Venture Path
                      </div>
                      <div className="text-xs font-bold text-[#171717]">
                        {nextMove.completedCount} of {nextMove.totalSteps} stages complete
                      </div>
                    </div>
                    <span className="text-[10px] font-mono-num px-2 py-0.5 rounded-full bg-[#FFF0E5] text-[#C44D00] font-semibold">
                      {Math.round((nextMove.completedCount / nextMove.totalSteps) * 100)}%
                    </span>
                  </div>

                  <div className="space-y-1">
                    {nextMove.milestones.map((m) => {
                      const milestoneLock = getFeatureLockState(m.route, state);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            setJourneyMenuOpen(false);
                            navigate(
                              m.route,
                              m.id === 'approve-idea' && nextMove.targetReportId
                                ? { reportId: nextMove.targetReportId }
                                : undefined
                            );
                          }}
                          className={`w-full flex items-start gap-2.5 p-2 rounded-[10px] text-left transition-colors cursor-pointer ${
                            m.current
                              ? 'bg-[#FFF8F2] border border-[#FED7AA]'
                              : milestoneLock.locked
                                ? 'opacity-65 hover:opacity-95 hover:bg-[#FAFAF9] border border-transparent'
                                : 'hover:bg-[#FAFAF9] border border-transparent'
                          }`}
                        >
                          {m.done ? (
                            <CheckCircle2 className="w-4 h-4 text-[#24724E] shrink-0 mt-0.5" />
                          ) : m.current ? (
                            <span className="w-4 h-4 rounded-full bg-[#FF7417] text-white text-[10px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                              {m.step}
                            </span>
                          ) : milestoneLock.locked ? (
                            <Lock className="w-3.5 h-3.5 text-[#858585] shrink-0 mt-0.5" />
                          ) : (
                            <Circle className="w-4 h-4 text-[#CFCFC7] shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`text-xs font-semibold truncate ${
                                  m.done
                                    ? 'text-[#686864] line-through'
                                    : m.current
                                      ? 'text-[#171717]'
                                      : 'text-[#52524E]'
                                }`}
                              >
                                {m.step}. {m.label}
                              </span>
                              {m.current ? (
                                <span className="text-[9px] font-bold uppercase text-[#C44D00] shrink-0">
                                  Next
                                </span>
                              ) : milestoneLock.locked ? (
                                <span className="text-[9px] font-semibold uppercase text-[#858585] shrink-0">
                                  Locked
                                </span>
                              ) : null}
                            </div>
                            <p className="text-[11px] text-[#858585] leading-snug mt-0.5">
                              {m.description}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setJourneyMenuOpen(false);
                      navigate(
                        nextMove.targetRoute,
                        nextMove.targetReportId
                          ? { reportId: nextMove.targetReportId }
                          : undefined
                      );
                    }}
                    className="w-full py-2 px-3 rounded-[10px] bg-[#171717] hover:bg-[#2A2A2A] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <span>{nextMove.ctaLabel}</span>
                    <ArrowRight className="w-3.5 h-3.5 text-[#FF8A36]" />
                  </button>
                </motion.div>
              </>
            )}
          </AnimatePresence>
        </div>

        {/* Compact Tactile Ceramic ⌘K Command Trigger */}
        <button
          type="button"
          onClick={() => setGlobalSearchOpen(true)}
          aria-label="Search workspace"
          className="h-8 px-3 rounded-full bg-[#FFFFFF] hover:bg-[#FFFFFF] border border-[#EAEAE5] hover:border-[#D6D6D0] bw-ceramic-control text-xs text-[#686864] hover:text-[#171717] flex items-center gap-2 transition-all cursor-pointer focus-ring"
        >
          <Search className="w-3.5 h-3.5 text-[#858585]" />
          <kbd className="text-[10px] font-mono-num text-[#686864]">⌘K</kbd>
        </button>

        {/* Tactile Ceramic Strategist Trigger */}
        {onOpenStrategist && (
          <button
            type="button"
            onClick={onOpenStrategist}
            aria-label="Open AI Strategist"
            className="h-8 px-2.5 rounded-full bg-[#FFFFFF] hover:bg-[#FFFFFF] border border-[#EAEAE5] hover:border-[#FFD0B3] bw-ceramic-control text-xs text-[#252525] hover:text-[#C44D00] flex items-center gap-1.5 transition-all cursor-pointer focus-ring"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#FF7417]" />
            <span className="hidden sm:inline font-medium text-xs">Strategist</span>
          </button>
        )}

        {/* Quiet Circular Notification Trigger + MarketWatch Alerts Dropdown */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              if (marketNotifications.length > 0) {
                setMarketAlertsOpen((prev) => !prev);
                setProfileMenuOpen(false);
                setJourneyMenuOpen(false);
              } else {
                onOpenNotifications();
              }
            }}
            aria-label={`Open notifications (${unreadCount} unread)`}
            className="relative w-8 h-8 rounded-full hover:bg-[#EFEFEB]/80 flex items-center justify-center text-[#5C5C58] hover:text-[#171717] transition-colors cursor-pointer focus-ring"
          >
            <Bell className="w-4 h-4" />
            {unreadCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#FF7417] text-white text-[9px] font-bold font-mono-num flex items-center justify-center">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>

          <AnimatePresence>
            {marketAlertsOpen && marketNotifications.length > 0 && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setMarketAlertsOpen(false)}
                />
                <motion.div
                  initial={reduced ? false : { opacity: 0, y: -4, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
                  transition={{ duration: 0.16, ease: BW_EASE }}
                  className="absolute right-0 mt-2 w-80 bg-[#FFFFFF] border border-[#E6E6E2] rounded-[14px] shadow-[0_14px_34px_rgba(17,17,17,0.09)] p-3 z-50"
                >
                  <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#EFEFEB]">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#858585]">
                      MarketWatch Alerts
                    </span>
                    {marketUnreadCount > 0 && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-[#FFF5ED] text-[#C44D00]">
                        {marketUnreadCount} unread
                      </span>
                    )}
                  </div>

                  <div className="space-y-1.5 max-h-64 overflow-y-auto mb-2.5">
                    {marketNotifications.slice(0, 6).map((alert) => (
                      <div
                        key={alert.notificationId}
                        className={`p-2 rounded-[10px] border transition-colors ${
                          alert.read
                            ? 'bg-[#FAFAF9] border-transparent opacity-75'
                            : 'bg-[#FFF5ED]/60 border-[#FFE2CC]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-xs font-semibold text-[#171717] leading-snug">
                            {alert.title}
                          </div>
                          {!alert.read && (
                            <button
                              type="button"
                              onClick={() => handleMarkMarketAlertRead(alert.notificationId)}
                              className="text-[10px] font-semibold text-[#C44D00] hover:underline shrink-0 cursor-pointer"
                            >
                              Mark read
                            </button>
                          )}
                        </div>
                        <p className="text-[11px] text-[#5C5C58] mt-0.5 leading-snug line-clamp-2">
                          {alert.message}
                        </p>
                      </div>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setMarketAlertsOpen(false);
                      onOpenNotifications();
                    }}
                    className="w-full py-1.5 px-3 rounded-[10px] bg-[#171717] hover:bg-[#2A2A2A] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <span>View all notifications</span>
                    <ArrowRight className="w-3.5 h-3.5 text-[#FF8A36]" />
                  </button>
                </motion.div>
              </>
            )}
          </AnimatePresence>
        </div>

        {/* Quiet Pill User Profile Dropdown */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setProfileMenuOpen((p) => !p)}
            aria-expanded={profileMenuOpen}
            aria-label="Open user profile menu"
            className="h-8 pl-1 pr-2.5 rounded-full hover:bg-[#EFEFEB]/80 flex items-center gap-2 transition-colors cursor-pointer focus-ring"
          >
            <div className="w-6 h-6 rounded-full bg-[#171717] text-white text-[10px] font-semibold flex items-center justify-center">
              {state.user.avatarInitials}
            </div>
            <span className="hidden sm:inline text-xs font-medium text-[#171717] whitespace-nowrap">
              {state.user.firstName}
            </span>
          </button>

          <AnimatePresence>
            {profileMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setProfileMenuOpen(false)}
                  aria-hidden="true"
                />
                <motion.div
                  data-frosted-nav="profile-menu"
                  initial={reduced ? false : { opacity: 0, y: -4, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={reduced ? undefined : { opacity: 0, y: -4, scale: 0.98 }}
                  transition={{ duration: 0.16, ease: BW_EASE }}
                  className="absolute right-0 mt-2 w-60 rounded-[18px] border border-[#E6E6E2]/85 bw-frosted-nav-elevated py-2 z-50"
                >
                  <div className="px-4 py-2.5 border-b border-[#EFEFEB]">
                    <div className="text-xs font-semibold text-[#171717]">
                      {state.user.firstName} {state.user.lastName}
                    </div>
                    <div className="text-[11px] text-[#858585] truncate mt-0.5">
                      {state.user.email}
                    </div>
                  </div>
                  <div className="py-1">
                    <button
                      type="button"
                      onClick={() => {
                        navigate('settings', { settingsTab: 'personal-profile' });
                        setProfileMenuOpen(false);
                      }}
                      className="w-full px-4 py-2 text-left text-xs text-[#252525] hover:bg-[#FAFAF9] flex items-center gap-2.5 cursor-pointer focus-ring-inset"
                    >
                      <User className="w-3.5 h-3.5 text-[#858585]" />
                      Personal Profile
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        navigate('settings', { settingsTab: 'business-profile' });
                        setProfileMenuOpen(false);
                      }}
                      className="w-full px-4 py-2 text-left text-xs text-[#252525] hover:bg-[#FAFAF9] flex items-center gap-2.5 cursor-pointer focus-ring-inset"
                    >
                      <Settings className="w-3.5 h-3.5 text-[#858585]" />
                      Workspace Settings
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        navigate('help-support');
                        setProfileMenuOpen(false);
                      }}
                      className="w-full px-4 py-2 text-left text-xs text-[#252525] hover:bg-[#FAFAF9] flex items-center gap-2.5 cursor-pointer focus-ring-inset"
                    >
                      <HelpCircle className="w-3.5 h-3.5 text-[#858585]" />
                      Help &amp; Strategy Support
                    </button>
                  </div>
                  <div className="my-1 border-t border-[#EFEFEB]" />
                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      logout();
                    }}
                    className="w-full px-4 py-2 text-left text-xs text-[#BC3E3E] hover:bg-[#FDF0F0] flex items-center gap-2.5 cursor-pointer focus-ring-inset"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign Out to Public Site
                  </button>
                </motion.div>
              </>
            )}
          </AnimatePresence>
        </div>
      </div>
    </header>
  );
};
