import { join } from "node:path";

export type RuntimeProfile = {
  kind: "production" | "development" | "test";
  userDataPath: string;
  setsPath: string | undefined;
  syntheticIdentity: boolean;
};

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
