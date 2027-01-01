import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveRuntimeProfile } from "../../runtimeProfile";

const paths = {
  appDataPath: join("profiles", "AppData"),
  documentsPath: join("profiles", "Documents"),
  productionUserDataPath: join("profiles", "existing-production")
};

describe("runtime profile resolution", () => {
  it.each([
    { isPackaged: false, isDevelopmentBuild: true, kind: "development" },
    { isPackaged: false, isDevelopmentBuild: false, kind: "production" },
    { isPackaged: true, isDevelopmentBuild: false, kind: "production" },
    { isPackaged: true, isDevelopmentBuild: true, kind: "production" }
  ])(
    "selects $kind for packaged=$isPackaged and development marker=$isDevelopmentBuild",
    ({ isPackaged, isDevelopmentBuild, kind }) => {
      const profile = resolveRuntimeProfile({
        ...paths,
        isPackaged,
        isDevelopmentBuild,
        isTest: false
      });

      if (kind === "development") {
        expect(profile).toEqual({
          kind: "development",
          userDataPath: join(paths.appDataPath, "linka.looks.development"),
          setsPath: join(paths.documentsPath, "LINKa Development"),
          syntheticIdentity: true
        });
      } else {
        expect(profile).toEqual({
          kind: "production",
          userDataPath: paths.productionUserDataPath,
          setsPath: undefined,
          syntheticIdentity: false
        });
      }
    }
  );

  it.each([
    { isPackaged: false, isDevelopmentBuild: false },
    { isPackaged: false, isDevelopmentBuild: true },
    { isPackaged: true, isDevelopmentBuild: false },
    { isPackaged: true, isDevelopmentBuild: true }
  ])(
    "prioritizes test overrides for packaged=$isPackaged and development marker=$isDevelopmentBuild",
    ({ isPackaged, isDevelopmentBuild }) => {
      const testUserDataPath = "тестовые профили/../точный userData";
      const testSetsPath = "тестовые наборы/../точная библиотека";

      expect(
        resolveRuntimeProfile({
          ...paths,
          isPackaged,
          isDevelopmentBuild,
          isTest: true,
          testUserDataPath,
          testSetsPath
        })
      ).toEqual({
        kind: "test",
        userDataPath: testUserDataPath,
        setsPath: testSetsPath,
        syntheticIdentity: false
      });
    }
  );

  it.each([
    {
      name: "no overrides",
      overrides: {},
      userDataPath: paths.productionUserDataPath,
      setsPath: undefined
    },
    {
      name: "only userData",
      overrides: { testUserDataPath: "test userData" },
      userDataPath: "test userData",
      setsPath: undefined
    },
    {
      name: "only sets",
      overrides: { testSetsPath: "test sets" },
      userDataPath: paths.productionUserDataPath,
      setsPath: "test sets"
    }
  ])("keeps test isolation with $name on a development build", (testCase) => {
    expect(
      resolveRuntimeProfile({
        ...paths,
        isPackaged: false,
        isDevelopmentBuild: true,
        isTest: true,
        ...testCase.overrides
      })
    ).toEqual({
      kind: "test",
      userDataPath: testCase.userDataPath,
      setsPath: testCase.setsPath,
      syntheticIdentity: false
    });
  });

  it("preserves a custom production path without normalizing or replacing it", () => {
    const productionUserDataPath = "Пользователь/старый профиль/../точный профиль";

    expect(
      resolveRuntimeProfile({
        ...paths,
        productionUserDataPath,
        isPackaged: true,
        isDevelopmentBuild: true,
        isTest: false
      })
    ).toEqual({
      kind: "production",
      userDataPath: productionUserDataPath,
      setsPath: undefined,
      syntheticIdentity: false
    });
  });

  it("joins development paths with spaces and non-ASCII characters", () => {
    const appDataPath = join("Пользователь Анна", "Данные приложений");
    const documentsPath = join("Пользователь Анна", "Мои документы");

    expect(
      resolveRuntimeProfile({
        ...paths,
        appDataPath,
        documentsPath,
        isPackaged: false,
        isDevelopmentBuild: true,
        isTest: false
      })
    ).toEqual({
      kind: "development",
      userDataPath: join(appDataPath, "linka.looks.development"),
      setsPath: join(documentsPath, "LINKa Development"),
      syntheticIdentity: true
    });
  });

  it.each([
    {
      kind: "production",
      isPackaged: true,
      userDataPath: paths.productionUserDataPath,
      setsPath: undefined,
      syntheticIdentity: false
    },
    {
      kind: "development",
      isPackaged: false,
      userDataPath: join(paths.appDataPath, "linka.looks.development"),
      setsPath: join(paths.documentsPath, "LINKa Development"),
      syntheticIdentity: true
    }
  ])("ignores test overrides outside test mode in $kind", (testCase) => {
    expect(
      resolveRuntimeProfile({
        ...paths,
        isPackaged: testCase.isPackaged,
        isDevelopmentBuild: true,
        isTest: false,
        testUserDataPath: "unused test userData",
        testSetsPath: "unused test sets"
      })
    ).toEqual({
      kind: testCase.kind,
      userDataPath: testCase.userDataPath,
      setsPath: testCase.setsPath,
      syntheticIdentity: testCase.syntheticIdentity
    });
  });

  it("does not mutate its input", () => {
    const input = {
      ...paths,
      isPackaged: false,
      isDevelopmentBuild: true,
      isTest: true,
      testUserDataPath: "test userData",
      testSetsPath: "test sets"
    };
    const original = { ...input };

    resolveRuntimeProfile(input);

    expect(input).toEqual(original);
  });
});
