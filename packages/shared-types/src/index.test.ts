import { describe, expect, it } from "vitest";
import {
  RegisterFormSchema,
  UpdateProfileSchema,
  UpdateSettingsSchema,
  UsernameSchema,
} from "./index.js";

describe("@nodus/shared-types validation", () => {
  it("normalizes valid usernames to lowercase", () => {
    expect(UsernameSchema.parse("  Nodus_Dev42  ")).toBe("nodus_dev42");
  });

  it("rejects reserved, short, and invalid usernames", () => {
    expect(UsernameSchema.safeParse("admin").success).toBe(false);
    expect(UsernameSchema.safeParse("ab").success).toBe(false);
    expect(UsernameSchema.safeParse("bad-name!").success).toBe(false);
  });

  it("requires password complexity and matching confirmation", () => {
    const bad = RegisterFormSchema.safeParse({
      displayName: "Alex",
      username: "alex_01",
      email: "alex@example.com",
      password: "weak",
      confirmPassword: "weak",
    });
    expect(bad.success).toBe(false);

    const mismatch = RegisterFormSchema.safeParse({
      displayName: "Alex",
      username: "alex_01",
      email: "alex@example.com",
      password: "Password1",
      confirmPassword: "Password2",
    });
    expect(mismatch.success).toBe(false);

    const good = RegisterFormSchema.safeParse({
      displayName: "Alex",
      username: "alex_01",
      email: "alex@example.com",
      password: "Password1",
      confirmPassword: "Password1",
    });
    expect(good.success).toBe(true);
  });

  it("rejects empty profile/settings patches", () => {
    expect(UpdateProfileSchema.safeParse({}).success).toBe(false);
    expect(UpdateSettingsSchema.safeParse({}).success).toBe(false);
  });

  it("enforces relay quota bounds", () => {
    expect(
      UpdateSettingsSchema.safeParse({ relayMaxStorageMb: 9000 }).success
    ).toBe(false);
    expect(
      UpdateSettingsSchema.safeParse({ relayMaxStorageMb: 100 }).success
    ).toBe(true);
  });
});
