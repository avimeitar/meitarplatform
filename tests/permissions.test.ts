import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS, BUILT_IN_ROLES, canGrant, rolePermissions } from "@/lib/permissions";

describe("permissions", () => {
  it("the locked admin role always has every permission, even ones not stored", () => {
    expect(rolePermissions({ locked: true, permissions: [] }).size).toBe(ALL_PERMISSIONS.length);
  });
  it("unknown permission names are ignored", () => {
    expect([...rolePermissions({ locked: false, permissions: ["leads.edit", "rm -rf"] })]).toEqual(["leads.edit"]);
  });
  it("nobody can grant what they don't have", () => {
    const agent = rolePermissions({ locked: false, permissions: BUILT_IN_ROLES.agent.permissions });
    const manager = rolePermissions({ locked: false, permissions: BUILT_IN_ROLES.manager.permissions });
    expect(canGrant(manager, agent)).toBe(true);
    expect(canGrant(agent, manager)).toBe(false);
    expect(canGrant(manager, new Set(["users.manage" as const]))).toBe(false);
  });
  it("agents see all leads but cannot manage users or reassign", () => {
    const a = new Set(BUILT_IN_ROLES.agent.permissions);
    expect(a.has("leads.view_all")).toBe(true);
    expect(a.has("users.manage")).toBe(false);
    expect(a.has("leads.assign")).toBe(false);
  });
  it("WhatsApp to many clients at once is only for the system administrators; conversations and templates are for everyone", () => {
    // even a role that has it stored does not get it
    const manager = rolePermissions({ locked: false, permissions: [...BUILT_IN_ROLES.manager.permissions, "whatsapp.send", "leads.bulk_message"] });
    expect(manager.has("whatsapp.send")).toBe(false);
    expect(manager.has("leads.bulk_message")).toBe(false);
    expect(manager.has("whatsapp.chat")).toBe(true);
    expect(manager.has("whatsapp.templates")).toBe(true);
    const agent = rolePermissions({ locked: false, permissions: BUILT_IN_ROLES.agent.permissions });
    expect(agent.has("whatsapp.chat")).toBe(true);
    expect(agent.has("whatsapp.templates")).toBe(true);
    expect(agent.has("whatsapp.send")).toBe(false);
    const admin = rolePermissions({ locked: true, permissions: [] });
    expect(admin.has("whatsapp.send")).toBe(true);
    expect(admin.has("leads.bulk_message")).toBe(true);
  });
});
