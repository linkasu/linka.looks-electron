import Store from "electron-store";

let instance: Store | undefined;

function getStore(): Store {
  return (instance ??= new Store());
}

export const eStore = {
  get(key: string, defaultValue?: unknown): unknown {
    return getStore().get(key, defaultValue);
  },
  set(key: string, value: unknown): void {
    getStore().set(key, value);
  },
  has(key: string): boolean {
    return getStore().has(key);
  },
  delete(key: string): void {
    getStore().delete(key);
  }
};
