"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bell,
  ChevronLeft,
  ChevronRight,
  Home,
  LogOut,
  Menu,
  MessageSquare,
  Network,
  Phone,
  Radio,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  User,
  Users,
  UsersRound,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/components/auth/auth-provider";
import { NodusLogo, NodusMark } from "@/components/brand/nodus-logo";
import { Avatar } from "@/components/ui/avatar";
import { ThemeToggle } from "@/components/ui/theme-controls";
import { TransportPill } from "@/components/ui/status";
import {
  ACCOUNT_NAV_ITEMS,
  PRIMARY_NAV_ITEMS,
  type NavItem,
} from "@/lib/navigation";
import { useOffline } from "@/lib/offline/offline-provider";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/stores/ui-store";
import { AmbientBackground } from "./ambient-background";
import { GlobalSearchModal } from "./global-search-modal";

const ICON_MAP = {
  Home,
  MessageSquare,
  Users,
  Radio,
  Network,
  Phone,
  UsersRound,
  Bell,
  User,
  Settings,
  ShieldCheck,
  Sparkles,
  UploadCloud,
};

function NavIcon({ name, className }: { name: NavItem["icon"]; className?: string }) {
  const Icon = ICON_MAP[name as keyof typeof ICON_MAP] ?? Home;
  return <Icon className={className} />;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, profile, signOut, configured } = useAuth();
  const {
    sidebarCollapsed,
    toggleSidebar,
    setSearchOpen,
    mobileMenuOpen,
    setMobileMenuOpen,
  } = useUiStore();

  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const { connectionState, pendingCount, browserOnline } = useOffline();

  useEffect(() => {
    setMounted(true);
  }, []);

  const profileRef = useRef<HTMLDivElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);

  const isOnline = browserOnline && connectionState !== "offline";

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname, setMobileMenuOpen]);

  const displayName =
    profile?.displayName ??
    (user?.user_metadata?.display_name as string | undefined) ??
    user?.email?.split("@")[0] ??
    "Account";
  const handle = profile?.username ? `@${profile.username}` : configured ? "Signed out" : "Setup pending";
  const isAdmin =
    profile?.role === "admin" ||
    (user?.app_metadata as { nodus_role?: string } | undefined)?.nodus_role === "admin";
  const visibleAccountNavItems = ACCOUNT_NAV_ITEMS.filter(
    (item) => !item.adminOnly || isAdmin
  );

  const handleSignOut = async () => {
    if (pendingCount > 0) {
      const proceed = window.confirm(
        `You have ${pendingCount} unsynchronized message(s) saved locally. Signing out keeps them scoped to this account on this device, but they will not send until you sign back in. Continue signing out?`
      );
      if (!proceed) return;
    }
    await signOut();
    toast.success("Signed out safely.");
    router.push("/login");
  };

  const statusPillMeta: {
    mode: "cloud" | "nearby" | "mesh" | "offline";
    label: string;
  } = (() => {
    switch (connectionState) {
      case "online_synced":
        return { mode: "cloud", label: "Online · Synced" };
      case "online_syncing":
        return { mode: "nearby", label: "Syncing..." };
      case "connected_pending":
        return { mode: "mesh", label: `Pending (${pendingCount})` };
      case "reconnecting":
        return { mode: "nearby", label: "Reconnecting" };
      case "server_unavailable":
        return { mode: "offline", label: "Server unreachable" };
      case "offline":
      default:
        return {
          mode: "offline",
          label: pendingCount > 0 ? `Offline · ${pendingCount} queued` : "Offline",
        };
    }
  })();

  const mobileDockItems = [
    PRIMARY_NAV_ITEMS[0]!,
    PRIMARY_NAV_ITEMS[1]!,
    PRIMARY_NAV_ITEMS[2]!,
    ACCOUNT_NAV_ITEMS[0]!,
  ];

  return (
    <div className="relative flex h-dvh-safe w-full overflow-hidden">
      <AmbientBackground />
      <GlobalSearchModal />

      {/* Desktop / Tablet Collapsible Glass Sidebar */}
      <aside
        className={cn(
          "hidden md:flex flex-col shrink-0 glass-panel border-y-0 border-l-0 rounded-none z-20 transition-all duration-200",
          sidebarCollapsed ? "w-[74px]" : "w-[238px]"
        )}
      >
        <div
          className={cn(
            "flex h-16 items-center border-b border-[var(--glass-border)] px-3.5",
            sidebarCollapsed ? "justify-center" : "justify-between"
          )}
        >
          <Link href="/home" className="min-w-0 focus-visible:rounded-xl">
            {sidebarCollapsed ? <NodusMark size={32} /> : <NodusLogo size={30} />}
          </Link>
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label="Collapse sidebar"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--glass-surface-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
        </div>

        {sidebarCollapsed && (
          <div className="flex justify-center pt-2.5">
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label="Expand sidebar"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-[var(--glass-surface-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}

        <nav
          aria-label="Primary navigation"
          className="flex-1 overflow-y-auto px-2.5 py-4 space-y-6"
        >
          <div className="space-y-1">
            {!sidebarCollapsed && (
              <p
                className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-widest"
                style={{ color: "var(--text-muted)" }}
              >
                Workspace
              </p>
            )}
            {PRIMARY_NAV_ITEMS.map((item) => {
              const active =
                pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  title={sidebarCollapsed ? item.label : undefined}
                  style={
                    active
                      ? {
                          background:
                            "color-mix(in srgb, var(--accent-500) 16%, var(--glass-surface-hover))",
                          borderColor:
                            "color-mix(in srgb, var(--accent-500) 38%, transparent)",
                          color: "var(--text-primary)",
                        }
                      : {
                          borderColor: "transparent",
                          color: "var(--text-secondary)",
                        }
                  }
                  className={cn(
                    "flex items-center gap-3 rounded-xl border px-3 py-2.5 text-sm font-medium transition-all hover:bg-[var(--glass-surface-hover)] hover:text-[var(--text-primary)]",
                    sidebarCollapsed && "justify-center px-0"
                  )}
                >
                  <NavIcon
                    name={item.icon}
                    className={cn("h-4.5 w-4.5 shrink-0", active && "text-[var(--accent-400)]")}
                  />
                  {!sidebarCollapsed && (
                    <span className="flex-1 truncate">{item.label}</span>
                  )}
                  {!sidebarCollapsed && item.phaseBadge && (
                    <span
                      className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                      style={{
                        background: "var(--glass-surface-hover)",
                        color: "var(--text-muted)",
                      }}
                    >
                      {item.phaseBadge}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>

          <div className="space-y-1">
            {!sidebarCollapsed && (
              <p
                className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-widest"
                style={{ color: "var(--text-muted)" }}
              >
                Account
              </p>
            )}
            {visibleAccountNavItems.map((item) => {
              const active =
                pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  title={sidebarCollapsed ? item.label : undefined}
                  style={
                    active
                      ? {
                          background:
                            "color-mix(in srgb, var(--accent-500) 16%, var(--glass-surface-hover))",
                          borderColor:
                            "color-mix(in srgb, var(--accent-500) 38%, transparent)",
                          color: "var(--text-primary)",
                        }
                      : {
                          borderColor: "transparent",
                          color: "var(--text-secondary)",
                        }
                  }
                  className={cn(
                    "flex items-center gap-3 rounded-xl border px-3 py-2.5 text-sm font-medium transition-all hover:bg-[var(--glass-surface-hover)] hover:text-[var(--text-primary)]",
                    sidebarCollapsed && "justify-center px-0"
                  )}
                >
                  <NavIcon
                    name={item.icon}
                    className={cn("h-4.5 w-4.5 shrink-0", active && "text-[var(--accent-400)]")}
                  />
                  {!sidebarCollapsed && (
                    <span className="flex-1 truncate">{item.label}</span>
                  )}
                </Link>
              );
            })}
          </div>
        </nav>

        <div className="border-t border-[var(--glass-border)] p-3">
          <Link
            href="/profile"
            className={cn(
              "flex items-center gap-2.5 rounded-xl p-2 transition-colors hover:bg-[var(--glass-surface-hover)]",
              sidebarCollapsed && "justify-center p-1"
            )}
          >
            <Avatar
              name={displayName}
              src={profile?.avatarUrl}
              size="sm"
              presence={user ? (isOnline ? "online" : "offline") : undefined}
            />
            {!sidebarCollapsed && (
              <div className="min-w-0 flex-1">
                <p
                  className="truncate text-xs font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {displayName}
                </p>
                <p
                  className="truncate text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {handle}
                </p>
              </div>
            )}
          </Link>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Header */}
        <header className="glass-panel pt-safe z-30 flex h-16 shrink-0 items-center justify-between gap-2 rounded-none border-x-0 border-t-0 px-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <Link href="/home" className="md:hidden shrink-0">
              <NodusLogo size={28} showWordmark={false} />
            </Link>

            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="glass-interactive flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-xl border border-[var(--glass-border)] px-3 text-xs sm:w-64 md:w-72"
              style={{ background: "var(--input-bg)", color: "var(--text-muted)" }}
              aria-label="Open global search"
            >
              <Search className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate flex-1 text-left">Search Nodus...</span>
              <kbd className="hidden sm:inline-flex rounded border border-[var(--glass-border)] px-1.5 py-0.5 text-[10px] font-mono">
                ⌘K
              </kbd>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div className="hidden sm:block">
              <TransportPill
                mode={mounted ? statusPillMeta.mode : "cloud"}
                label={mounted ? statusPillMeta.label : "Online · Synced"}
              />
            </div>

            <ThemeToggle compact />

            {/* Notifications Popover */}
            <div className="relative" ref={notifRef}>
              <button
                type="button"
                onClick={() => setNotifOpen((v) => !v)}
                aria-label="Notifications"
                className="glass-panel glass-interactive flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl"
                style={{ color: "var(--text-primary)" }}
              >
                <Bell className="h-4 w-4" />
              </button>
              <AnimatePresence>
                {notifOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.98 }}
                    transition={{ duration: 0.14 }}
                    className="glass-panel-strong fixed right-3 top-16 sm:absolute sm:right-0 sm:top-11 z-50 w-[calc(100vw-24px)] max-w-xs rounded-2xl p-4"
                  >
                    <div className="flex items-center justify-between pb-3 border-b border-[var(--glass-border)]">
                      <span className="text-sm font-semibold">Notifications</span>
                      <Link
                        href="/notifications"
                        onClick={() => setNotifOpen(false)}
                        className="text-xs font-medium"
                        style={{ color: "var(--accent-400)" }}
                      >
                        View all
                      </Link>
                    </div>
                    <p
                      className="py-6 text-center text-xs leading-relaxed"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      No new notifications. Mentions, contact requests, and security alerts will appear here.
                    </p>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Profile Menu */}
            <div className="relative" ref={profileRef}>
              <button
                type="button"
                onClick={() => setProfileMenuOpen((v) => !v)}
                aria-label="Open profile menu"
                className="flex cursor-pointer items-center gap-2 rounded-full p-0.5 transition-transform active:scale-95"
              >
                <Avatar name={displayName} src={profile?.avatarUrl} size="sm" />
              </button>

              <AnimatePresence>
                {profileMenuOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.98 }}
                    transition={{ duration: 0.14 }}
                    className="glass-panel-strong fixed right-3 top-16 sm:absolute sm:right-0 sm:top-11 z-50 w-56 rounded-2xl p-2"
                  >
                    <div className="px-3 py-2 border-b border-[var(--glass-border)] mb-1">
                      <p className="truncate text-sm font-semibold">{displayName}</p>
                      <p className="truncate text-xs" style={{ color: "var(--text-muted)" }}>
                        {user?.email ?? handle}
                      </p>
                    </div>
                    <Link
                      href="/profile"
                      onClick={() => setProfileMenuOpen(false)}
                      className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium hover:bg-[var(--glass-surface-hover)]"
                    >
                      <User className="h-3.5 w-3.5" /> Profile
                    </Link>
                    <Link
                      href="/settings"
                      onClick={() => setProfileMenuOpen(false)}
                      className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium hover:bg-[var(--glass-surface-hover)]"
                    >
                      <Settings className="h-3.5 w-3.5" /> Settings
                    </Link>
                    {user ? (
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          void handleSignOut();
                        }}
                        className="mt-1 flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium text-red-400 hover:bg-red-500/10"
                      >
                        <LogOut className="h-3.5 w-3.5" /> Sign out
                      </button>
                    ) : (
                      <Link
                        href="/login"
                        onClick={() => setProfileMenuOpen(false)}
                        className="mt-1 flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium"
                        style={{ color: "var(--accent-400)" }}
                      >
                        <User className="h-3.5 w-3.5" /> Sign in
                      </Link>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </header>

        {/* Scrollable Route Content */}
        <main className="min-h-0 flex-1 overflow-y-auto overflow-x-clip px-3 py-4 pb-24 sm:px-5 sm:py-5 md:pb-6">
          <div className="mx-auto w-full max-w-[1440px]">{children}</div>
        </main>
      </div>

      {/* Mobile Bottom Glass Dock */}
      <nav
        aria-label="Mobile navigation"
        className="glass-panel-strong pb-safe fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-x-0 border-b-0 rounded-t-2xl px-1 pt-1.5 md:hidden"
      >
        {mobileDockItems.map((item) => {
          const active =
            pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              key={item.id}
              href={item.href}
              style={{
                color: active ? "var(--accent-400)" : "var(--text-secondary)",
              }}
              className="flex min-w-[56px] flex-col items-center gap-0.5 rounded-xl px-2 py-1.5 text-[10px] font-medium transition-colors"
            >
              <NavIcon name={item.icon} className="h-5 w-5" />
              <span>{item.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="More navigation"
          style={{ color: "var(--text-secondary)" }}
          className="flex min-w-[56px] cursor-pointer flex-col items-center gap-0.5 rounded-xl px-2 py-1.5 text-[10px] font-medium"
        >
          <Menu className="h-5 w-5" />
          <span>More</span>
        </button>
      </nav>

      {/* Mobile Slide-Up Menu Sheet */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm md:hidden"
            onClick={() => setMobileMenuOpen(false)}
          >
            <motion.div
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", stiffness: 360, damping: 34 }}
              onClick={(e) => e.stopPropagation()}
              className="glass-panel-strong pb-safe absolute inset-x-0 bottom-0 rounded-t-3xl p-5"
            >
              <div className="mb-4 flex items-center justify-between">
                <NodusLogo size={28} />
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close menu"
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl hover:bg-[var(--glass-surface-hover)]"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                {[...PRIMARY_NAV_ITEMS, ...visibleAccountNavItems].map((item) => (
                  <Link
                    key={item.id}
                    href={item.href}
                    className="glass-panel flex items-center gap-2.5 rounded-xl px-3.5 py-3 text-sm font-medium"
                  >
                    <NavIcon name={item.icon} className="h-4 w-4 text-[var(--accent-400)]" />
                    <span className="truncate">{item.label}</span>
                  </Link>
                ))}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
