// Packaging of "LINKa Лаборатория". Starts from the product's electron-builder settings
// (package.json → build) and changes only what keeps the lab apart from «LINKa. смотри»:
// another appId, name, profile, install folder, no file associations, no publishing/updates.
// Run from the repository root:
//   npx electron-builder --config lab/electron-builder.config.cjs --win --dir
const pkg = require("../package.json");

const product = pkg.build;
const LAB_APP_ID = "su.linka.looks.lab";
const LAB_PRODUCT_NAME = "LINKa Лаборатория";

module.exports = {
  ...product,
  appId: LAB_APP_ID,
  productName: LAB_PRODUCT_NAME,
  // Inside lab/dist so the product's prettier/eslint/git ignores already cover it.
  directories: { output: process.env.LAB_OUTPUT || "lab/dist/release", buildResources: "build" },
  // Electron already installed by npm ci; avoids a second download of the runtime.
  electronDist: "node_modules/electron/dist",
  extraMetadata: {
    name: "linka.looks.lab",
    productName: LAB_PRODUCT_NAME,
    version: `${pkg.version}-lab`,
    main: "lab/dist-electron/main.js"
  },
  files: [
    "lab/dist/**/*",
    "!lab/dist/release/**/*",
    "lab/dist-electron/**/*",
    "node_modules/@linkasu/tobii-electron/**/*",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "vendor/predictor/**/*",
    "package.json"
  ],
  // .linka files keep opening in the real «Смотри».
  fileAssociations: [],
  publish: null,
  artifactName: "linka-lab-${version}-${os}-${arch}.${ext}",
  win: {
    ...product.win,
    extraResources: [
      ...product.win.extraResources,
      {
        // Native helper of computer control: gaze, UI Automation, input (lab/native/LabControl).
        from: "./lab/native/LabControl/dist/bin/Release/",
        to: "extraResources/lab-control",
        filter: [
          "LabControl.exe",
          "LabControl.exe.config",
          "Tobii.EyeX.Client.dll",
          "Tobii.Interaction.Model.dll",
          "Tobii.Interaction.Net.dll"
        ]
      }
    ]
  },
  nsis: {
    ...product.nsis,
    perMachine: false,
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    shortcutName: LAB_PRODUCT_NAME,
    uninstallDisplayName: LAB_PRODUCT_NAME
  },
  mac: undefined,
  linux: undefined
};
