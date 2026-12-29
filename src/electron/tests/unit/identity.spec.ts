import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LooksIdentityClient, type IdentityRequest } from "@/electron/telemetry/identity";

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => false } }));

let directory: string;
let registered: string[];
let denied: string[];

const client = () =>
  new LooksIdentityClient({
    directory,
    endpoint: "https://identity.test",
    platform: "windows",
    policyVersion: "1"
  });

function token(key: string) {
  return {
    access_token: "a".repeat(100),
    token_type: "Bearer",
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    installation_key: key
  };
}

const server: IdentityRequest = async (url, init) => {
  if (url.endsWith("/telemetry-preference")) {
    const key = registered[registered.length - 1];
    denied.push(key);
    const body = { product: "linka-looks", preference: "denied", installation_key: key };
    return { ok: true, status: 200, body };
  }
  if (!url.endsWith("/installations")) throw new Error(`unexpected request ${url}`);
  const sent = JSON.parse(String(init.body));
  const key = String(registered.length + 1).repeat(64);
  registered.push(key);
  const body = {
    installation_key: key,
    product: "linka-looks",
    platform: sent.platform,
    preference: "allowed",
    policy_version: sent.policy_version,
    refresh_token: "r".repeat(100),
    metrics_token: token(key)
  };
  return { ok: true, status: 200, body };
};

describe("LooksIdentityClient", () => {
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "linka-identity-test-"));
    registered = [];
    denied = [];
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("keeps one installation when every start sends two events at once", async () => {
    for (let start = 0; start < 3; start++) {
      const identity = client();
      const [first, second] = await Promise.all([
        identity.getAccess(server),
        identity.getAccess(server)
      ]);
      expect(first.installationKey).toBe("1".repeat(64));
      expect(second.installationKey).toBe("1".repeat(64));
    }
    expect(registered).toHaveLength(1);
  });

  it("tries again after a failed registration", async () => {
    const identity = client();
    const offline: IdentityRequest = async () => {
      throw new Error("offline");
    };
    const failed = await Promise.allSettled([
      identity.getAccess(offline),
      identity.getAccess(offline)
    ]);
    expect(failed.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect((await identity.getAccess(server)).installationKey).toBe("1".repeat(64));
  });

  it("denies an installation whose registration is still running", async () => {
    const identity = client();
    const access = identity.getAccess(server);
    expect(await identity.deny(server)).toBe(true);
    await access;
    expect(denied).toEqual(registered);
    expect(readdirSync(directory)).toEqual([]);
  });
});
