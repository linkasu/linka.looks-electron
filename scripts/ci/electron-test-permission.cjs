function assertElectronDesktopAllowed(env = process.env) {
  if (env.GITHUB_ACTIONS === "true" || env.E2E_ALLOW_VISIBLE_DESKTOP === "1") return;
  const error = new Error(
    "VISIBLE_ELECTRON_REQUIRES_OPT_IN: Electron tests open visible windows. " +
      "Use GitHub Actions or a ready dedicated desktop, or intentionally run " +
      "E2E_ALLOW_VISIBLE_DESKTOP=1 npm run test:e2e."
  );
  error.code = "VISIBLE_ELECTRON_REQUIRES_OPT_IN";
  throw error;
}

module.exports = { assertElectronDesktopAllowed };

if (require.main === module) {
  try {
    assertElectronDesktopAllowed();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
