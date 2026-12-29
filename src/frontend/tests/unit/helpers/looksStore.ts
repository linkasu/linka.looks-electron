import { createPinia, setActivePinia } from "pinia";
import { useLooksStore } from "@/frontend/store";

export function createLooksTestContext() {
  const pinia = createPinia();
  setActivePinia(pinia);
  return { pinia, store: useLooksStore(pinia) };
}
