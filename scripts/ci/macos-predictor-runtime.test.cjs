const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const source = "ec07b2cd49c1c2c684e6643f0dab75cf5895ebca";

test("macOS runtime workflow is native, pinned, read-only and never grants approval", () => {
  const workflow = fs.readFileSync(
    path.join(__dirname, "../../.github/workflows/macos-predictor-runtime.yml"),
    "utf8"
  );
  assert.match(workflow, /pull_request:\n {4}paths:/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /permissions:\n {2}contents: read/);
  assert.match(workflow, /runner: macos-26\n\s+target: aarch64-apple-darwin/);
  assert.match(workflow, /runner: macos-15-intel\n\s+target: x86_64-apple-darwin/);
  assert.match(workflow, new RegExp(`SOURCE_SHA: ${source}`));
  assert.match(workflow, /repository: linkasu\/linka\.predictor-rust/);
  assert.match(workflow, /ref: \$\{\{ env.SOURCE_SHA \}\}/);
  assert.equal((workflow.match(/persist-credentials: false/g) || []).length, 2);
  assert.match(workflow, /git -C predictor-source rev-parse HEAD/);
  assert.match(
    workflow,
    /cargo \+1\.98\.1 build --locked --release -p predictor-cli --no-default-features --bin lp-electron --target "\$TARGET"/
  );
  assert.match(workflow, /b3e736c8b42f6b75f39c26076d13ac99a65e6d10ef43b92de13ac288953b430a/);
  assert.match(workflow, /13330710/);
  assert.match(workflow, /MACOSX_DEPLOYMENT_TARGET: "12.0"/);
  assert.match(workflow, /"vtool", "-show-build"/);
  assert.match(workflow, /git -C predictor-source archive --format=tar/);
  assert.match(workflow, /GITHUB_RUN_ATTEMPT/);
  assert.match(workflow, /productionApproved: false/);
  assert.match(workflow, /actions\/upload-artifact@v4/);
  assert.match(
    workflow,
    /name: macos-predictor-\$\{\{ matrix.target \}\}-\$\{\{ github.run_id \}\}-\$\{\{ github.run_attempt \}\}/
  );
  assert.doesNotMatch(
    workflow,
    /pull_request_target|contents: write|gh release|git tag|cargo .* (train|evaluate)/
  );
});

// Same request/boundary/error contract as upstream windows-runtime.yml; no model evaluation.
test(
  "native public RU model protocol smoke",
  { skip: !process.env.PREDICTOR_RUNTIME_BINARY, timeout: 90000 },
  () => {
    assert.equal(process.platform, "darwin");
    const binary = path.resolve(process.env.PREDICTOR_RUNTIME_BINARY);
    const model = path.resolve(process.env.PREDICTOR_RUNTIME_MODEL);
    const invoke = (modelPath, q, expected, minimum = 0) => {
      const result = spawnSync(binary, [modelPath], {
        input: JSON.stringify({ q, lang: "ru", limit: 5 }),
        encoding: "utf8",
        timeout: 10000,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, PATH: "/usr/bin:/bin" }
      });
      assert.ifError(result.error);
      assert.equal(result.status, expected);
      if (expected === 0) {
        const response = JSON.parse(result.stdout);
        assert(Array.isArray(response.text));
        assert(response.text.length >= minimum && response.text.length <= 5);
        assert(response.pos <= 0);
        assert.equal(typeof response.endOfWord, "boolean");
      } else {
        assert.equal(result.stdout, "");
        assert.equal(result.stderr.trim(), `predictor sidecar failed (${expected})`);
      }
    };
    invoke(model, "я хочу ", 0, 1);
    invoke(model, "", 0);
    const ending = "я хочу ";
    const boundary = " ".repeat(16384 - Buffer.byteLength(ending)) + ending;
    assert.equal(Buffer.byteLength(boundary), 16384);
    invoke(model, boundary, 0, 1);
    invoke(model, "я".repeat(8193), 12);
    invoke(`${model}.missing`, "", 10);
    const corrupt = `${model}.corrupt`;
    fs.writeFileSync(corrupt, "not a model", { flag: "wx" });
    try {
      invoke(corrupt, "", 11);
    } finally {
      fs.unlinkSync(corrupt);
    }
  }
);
