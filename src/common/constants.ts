import { homedir } from "os";
import { resolveLibraryPath } from "./libraryPath";
export const HOME_DIR = resolveLibraryPath(process.env.LINKA_HOME_DIR, homedir());
