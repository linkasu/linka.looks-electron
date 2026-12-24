const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const workflow = fs.readFileSync(
  path.join(__dirname, "../../.github/workflows/macos-candidate.yml"),
  "utf8"
);
test("candidate is manual own-main build only, not a publisher", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(
    workflow,
    /pull_request:|workflow_run:|contents: write|gh release|skipSigning/
  );
  assert.match(workflow, /github\.repository == 'linkasu\/linka\.looks-electron'/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /environment: release-production/);
  assert.match(workflow, /actions: read/);
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /persist-credentials: false/);
});
test("one native build preserves original config and does not invoke Windows prehook", () => {
  assert.match(workflow, /runner: macos-15\n\s+arch: arm64/);
  assert.match(workflow, /runner: macos-15-intel\n\s+arch: x64/);
  assert.equal((workflow.match(/node_modules\/\.bin\/electron-builder --mac/g) || []).length, 1);
  assert.match(workflow, /--publish never/);
  assert.doesNotMatch(workflow, /npm run electron:build|sed -i|writeFileSync\([^)]*package\.json/);
  assert.match(workflow, /npm ci --ignore-scripts/);
  assert.match(workflow, /macos-runtime-input\.cjs/);
  assert.match(workflow, /filter=latest/);
  assert.match(workflow, /merge-base --is-ancestor/);
  assert.match(workflow, /codesign --verify --deep --strict/);
  assert.match(workflow, /stapler validate/);
  assert.match(workflow, /spctl --assess/);
  assert.match(workflow, /resources\(before, current, signing=True\)/);
  assert.match(workflow, /bundle_equal\(current, unpacked\)/);
});
test("signing secrets exist only in the build step and artifact upload is success-only", () => {
  const before = workflow.split("- name: Build once with signing and notarization")[0];
  assert.doesNotMatch(before, /secrets\./);
  assert.equal((workflow.match(/secrets\./g) || []).length, 5);
  assert.match(workflow, /CSC_IDENTITY_AUTO_DISCOVERY: "true"/);
  assert.match(workflow, /if: success\(\)/);
  assert.match(workflow, /if: failure\(\)/);
});
