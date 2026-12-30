import { join } from "node:path";

export type RuntimeProfile = {
  kind: "production" | "development" | "test";
  userDataPath: string;
  setsPath: string | undefined;
  syntheticIdentity: boolean;
};

export type RuntimeProfileView = Pick<RuntimeProfile, "kind" | "setsPath" | "syntheticIdentity">;

export function isRuntimeProfileView(value: unknown): value is RuntimeProfileView {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("kind" in value) ||
    !("syntheticIdentity" in value) ||
    typeof value.syntheticIdentity !== "boolean"
  )
    return false;
  const setsPath = "setsPath" in value ? value.setsPath : undefined;
  if (setsPath !== undefined && typeof setsPath !== "string") return false;
  switch (value.kind) {
    case "development":
      return value.syntheticIdentity && typeof setsPath === "string" && setsPath.length > 0;
    case "production":
      return !value.syntheticIdentity && setsPath === undefined;
    case "test":
      return !value.syntheticIdentity;
    default:
      return false;
  }
}

export function resolveRuntimeProfile(input: {
  isPackaged: boolean;
  isDevelopmentBuild: boolean;
  isTest: boolean;
  appDataPath: string;
  documentsPath: string;
  productionUserDataPath: string;
  testUserDataPath?: string;
  testSetsPath?: string;
}): RuntimeProfile {
  if (input.isTest) {
    return {
      kind: "test",
      userDataPath: input.testUserDataPath ?? input.productionUserDataPath,
      setsPath: input.testSetsPath,
      syntheticIdentity: false
    };
  }

  if (!input.isPackaged && input.isDevelopmentBuild) {
    return {
      kind: "development",
      userDataPath: join(input.appDataPath, "linka.looks.development"),
      setsPath: join(input.documentsPath, "LINKa Development"),
      syntheticIdentity: true
    };
  }

  return {
    kind: "production",
    userDataPath: input.productionUserDataPath,
    setsPath: undefined,
    syntheticIdentity: false
  };
}
