import defaultEmblem from "./assets/university-emblem.png";

export type InstitutionThemeOverrides = {
  light?: Record<string, string>;
  dark?: Record<string, string>;
};

// Centralized public institutional branding and defaults; never place secrets here.
export const institution = {
  name: "Debanga Hazarika University",
  shortName: "Deb Uni",
  productName: "THE HAZARIKA ERP",
  logo: "/favicon.svg",
  favicon: "/favicon.svg",
  emblem: defaultEmblem,
  academicYear: "2026–27",
  websiteUrl: "",
  locale: "en-IN",
  timeZone: "Asia/Kolkata",
  contact: "hello@example.edu",
  appearance: "light" as "light" | "dark" | "system",
  copy: {
    signInHeading: "Sign in",
    signInDescription: "Sign in with your Linga University account.",
    resetPasswordHeading: "Change your temporary password",
    resetPasswordDescription:
      "Create a new personal password to get started. You’ll sign in again afterward.",
    workspaceSubtitle: "Welcome Back. Your Digital Uni Experience starts here.",
  },
  themeOverrides: {} as InstitutionThemeOverrides,
} as const;

export const categoryLabels = {
  staff: "Staff",
  faculty: "Faculty",
  executive: "Executive",
  student: "Student",
  parent: "Parent",
} as const;
