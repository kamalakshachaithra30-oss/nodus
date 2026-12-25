export interface NavItem {
  id: string;
  label: string;
  href: string;
  icon:
    | "Home"
    | "MessageSquare"
    | "Users"
    | "UsersRound"
    | "Bell"
    | "User"
    | "Settings"
    | "Radio"
    | "Network"
    | "Phone"
    | "Sparkles"
    | "ShieldCheck"
    | "CheckSquare"
    | "Calendar"
    | "Compass"
    | "UploadCloud";
  group: "core" | "account" | "upcoming";
  phaseBadge?: string;
  adminOnly?: boolean;
  description: string;
}

export const PRIMARY_NAV_ITEMS: NavItem[] = [
  {
    id: "home",
    label: "Home",
    href: "/home",
    icon: "Home",
    group: "core",
    description: "Unified command center and connection status",
  },
  {
    id: "chats",
    label: "Chats",
    href: "/chats",
    icon: "MessageSquare",
    group: "core",
    description: "One unified inbox across every transport",
  },
  {
    id: "contacts",
    label: "Contacts",
    href: "/contacts",
    icon: "Users",
    group: "core",
    description: "People, requests, discovery, and blocks",
  },
  {
    id: "nearby",
    label: "Nearby",
    href: "/nearby",
    icon: "Radio",
    group: "core",
    description: "QR pairing, trusted peers, and direct WebRTC links",
  },
  {
    id: "mesh",
    label: "Mesh",
    href: "/mesh",
    icon: "Network",
    group: "core",
    description: "Opt-in store-and-forward relay, quotas, and route history",
  },
  {
    id: "groups",
    label: "Groups",
    href: "/groups",
    icon: "UsersRound",
    group: "core",
    description: "Role-based groups, communities, channels, polls & events",
  },
  {
    id: "calls",
    label: "Calls",
    href: "/calls",
    icon: "Phone",
    group: "core",
    description: "Voice/video history, privacy controls & SFU status",
  },
  {
    id: "ai",
    label: "AI Hub",
    href: "/ai",
    icon: "Sparkles",
    group: "core",
    description: "Privacy-first assistant, translation, summaries & writing help",
  },
  {
    id: "notifications",
    label: "Notifications",
    href: "/notifications",
    icon: "Bell",
    group: "core",
    description: "Activity, mentions, and security alerts",
  },
];

export const ACCOUNT_NAV_ITEMS: NavItem[] = [
  {
    id: "profile",
    label: "Profile",
    href: "/profile",
    icon: "User",
    group: "account",
    description: "Identity, username, status, and devices",
  },
  {
    id: "security",
    label: "Trust & Security",
    href: "/security",
    icon: "ShieldCheck",
    group: "account",
    description: "Passkeys, MFA, encryption audit, export & deletion",
  },
  {
    id: "settings",
    label: "Settings",
    href: "/settings",
    icon: "Settings",
    group: "account",
    description: "Theme, accents, privacy, sessions, and relay",
  },
  {
    id: "releases",
    label: "Release Manager",
    href: "/admin/releases",
    icon: "UploadCloud",
    group: "account",
    adminOnly: true,
    description: "Developer APK publishing & Supabase cloud updates",
  },
];

export const ALL_NAV_ITEMS: NavItem[] = [
  ...PRIMARY_NAV_ITEMS,
  ...ACCOUNT_NAV_ITEMS,
];
