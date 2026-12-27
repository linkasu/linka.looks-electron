const assert = require("node:assert/strict");
const { test } = require("node:test");
const { resolve } = require("node:path");
const { ESLint } = require("eslint");

const eslint = new ESLint({ cwd: resolve(__dirname, "../..") });

for (const directory of ["dist-electron", "dist_electron"]) {
  test(`ESLint ignores generated output in ${directory}`, async () => {
    assert.equal(await eslint.isPathIgnored(`${directory}/bundled/background.js`), true);
  });
}

test("ESLint still checks tracked TypeScript source", async () => {
  const filePath = "src/common/constants.ts";
  assert.equal(await eslint.isPathIgnored(filePath), false);
  const [result] = await eslint.lintText("export const invalid: any = 1;\n", { filePath });
  assert.ok(result.errorCount > 0);
});
