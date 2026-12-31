import { createLocalJWKSet, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import fixture from "../fixtures/account-contract.json";

const keys = createLocalJWKSet(fixture.jwks);
const options = {
  issuer: "identity.test",
  audience: "linka-product-registration",
  algorithms: ["EdDSA"],
  typ: "JWT"
};
const matrix = [
  ["valid", true, true],
  ["wrong_issuer", false, false],
  ["wrong_audience", false, false],
  ["wrong_product", true, false],
  ["wrong_installation", true, false],
  ["wrong_key", false, false],
  ["unknown_kid", false, false]
];

describe("synthetic I1 receipt interoperability", () => {
  it("pins the public-only fixture and all seven expected outcomes", () => {
    expect(fixture.fixture_version).toBe(1);
    expect(fixture.purpose).toBe("synthetic-only");
    expect(fixture.issuer).toBe("identity.test");
    expect(fixture.context).toEqual({
      product: "linka-looks",
      installation_key: "b".repeat(64)
    });
    expect(fixture.claims).toEqual({
      contract_version: 1,
      iss: "identity.test",
      sub: "a".repeat(64),
      aud: "linka-product-registration",
      product: "linka-looks",
      subject_type: "registration_receipt",
      installation_key: "b".repeat(64),
      holder_role: "self",
      policy_version: "product-registration-v1",
      verified_at: 1799999940,
      iat: 1800000000,
      jti: "42146367-e93b-4114-8299-64c13f2760d1"
    });
    expect(fixture.jwks.keys).toHaveLength(1);
    for (const key of fixture.jwks.keys) {
      expect(key).toMatchObject({ kty: "OKP", crv: "Ed25519", kid: "test" });
      expect(key.x).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(
        Object.keys(key).every((name) =>
          ["kty", "crv", "x", "kid", "alg", "use", "x-linka-state"].includes(name)
        )
      ).toBe(true);
    }
    expect(
      fixture.vectors.map((vector) => [
        vector.name,
        vector.server_receipt_valid,
        vector.context_valid
      ])
    ).toEqual(matrix);
  });

  it.each(fixture.vectors)(
    "$name verifies independently and binds to the caller",
    async (vector) => {
      const verification = jwtVerify(vector.receipt, keys, options);
      if (!vector.server_receipt_valid) {
        await expect(verification).rejects.toThrow();
        return;
      }
      const { payload } = await verification;
      expect(
        payload.product === fixture.context.product &&
          payload.installation_key === fixture.context.installation_key
      ).toBe(vector.context_valid);
    }
  );

  it.each([1, 4000000000])("keeps the canonical receipt valid at Unix %i", async (unix) => {
    const vector = fixture.vectors.find((entry) => entry.name === "valid");
    expect(vector).toBeDefined();
    const { payload } = await jwtVerify(vector!.receipt, keys, {
      ...options,
      currentDate: new Date(unix * 1000)
    });
    expect(payload).toEqual(fixture.claims);
    expect(payload).not.toHaveProperty("exp");
  });
});
