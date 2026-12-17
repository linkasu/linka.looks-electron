// ESLint 10 looks up the config next to each file, so this one applies to lab/ only:
// the product rules, minus the lab build output.
import product from "../eslint.config.mjs";

export default [{ ignores: ["dist/**", "dist-electron/**"] }, ...product];
