// Entry of "LINKa Лаборатория" — the isolated test build of «LINKa. смотри».
//
// It runs the unchanged product code from src/, but as a different application, so nothing a
// tester does here can change the installed «Смотри»:
//   - own profile        %APPDATA%\linka.looks.lab   (settings, Bubble, TTS token, caches);
//                        seeded once from the product's settings and activation
//   - own card sets      Документы\LINKa Лаборатория (a one-time copy of Документы\LINKa)
//   - no auto-update     electron-updater is replaced by a stub at build time
//   - no telemetry       metric/identity requests go to a closed local port
// Everything here must run before the product entry is imported, because it reads the profile
// path at import time.

import { app } from "electron";
import { copyFileSync, cpSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { registerComputerControlLauncher } from "./control/launcher";
import {
  LAB_APP_NAME,
  LAB_CARDS_FOLDER,
  PRODUCT_APP_NAME,
  PRODUCT_CARDS_FOLDER,
  SEEDED_PROFILE_FILES
} from "./identity";

app.setName(LAB_APP_NAME);
if (!(process.env.IS_TEST === "1" && process.env.TEST_USER_DATA_DIR)) {
  const labProfile = join(app.getPath("appData"), LAB_APP_NAME);
  const productProfile = join(app.getPath("appData"), PRODUCT_APP_NAME);
  // First launch: start from the product's settings and activation, so the tester sees familiar
  // «Смотри». Copied once and only when missing; the product profile is only read.
  mkdirSync(labProfile, { recursive: true });
  for (const file of SEEDED_PROFILE_FILES) {
    const from = join(productProfile, file);
    const to = join(labProfile, file);
    if (existsSync(from) && !existsSync(to)) {
      try {
        copyFileSync(from, to);
      } catch {
        /* Missing settings only mean a fresh lab profile. */
      }
    }
  }
  app.setPath("userData", labProfile);
}

const documents = join(homedir(), "Documents");
const labCards = join(documents, LAB_CARDS_FOLDER);
const productCards = join(documents, PRODUCT_CARDS_FOLDER);
if (!process.env.LINKA_HOME_DIR) {
  if (!existsSync(labCards) && existsSync(productCards)) {
    try {
      // Copy, never link: the lab may edit or break sets without touching the real ones.
      cpSync(productCards, labCards, { recursive: true, errorOnExist: false, force: false });
    } catch {
      /* An incomplete copy only means fewer sets in the lab. */
    }
  }
  process.env.LINKA_HOME_DIR = labCards;
}

// Port 9 (discard) on loopback: requests fail at once and nothing leaves the computer.
process.env.LINKA_METRICS_URL = "http://127.0.0.1:9";
process.env.LINKA_IDENTITY_URL = "http://127.0.0.1:9";

// Computer control (lab only): a launcher button in «Смотри» and the control session behind it.
registerComputerControlLauncher();

void import("../../src/electron/main");
