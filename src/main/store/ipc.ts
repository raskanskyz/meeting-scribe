import { ipcMain, safeStorage } from "electron";
import path from "node:path";
import type { Settings, StoreConfig, StoreKeys, StoreRole } from "../../shared/types";
import { createRegistry, type StoreRegistry } from "./registry";
import { createVault } from "./secrets";

let registry: StoreRegistry | null = null;

/** The registry every part of the app reaches stores through; null until registerStoreIpc ran */
export const storeRegistry = (): StoreRegistry | null => registry;

export function registerStoreIpc(env: {
  userDataDir: string;
  loadSettings(): Settings;
  saveSettings(patch: Partial<Settings>): Promise<Settings>;
}): void {
  registry = createRegistry({
    loadSettings: env.loadSettings,
    saveSettings: env.saveSettings,
    vault: createVault(path.join(env.userDataDir, "store-keys.json"), safeStorage),
  });
  const r = registry;

  ipcMain.handle("store:state", () => r.state());
  ipcMain.handle(
    "store:save",
    async (_e, config: Omit<StoreConfig, "id"> & { id?: string }, keys?: StoreKeys) => {
      const id = await r.save(config, keys);
      // the first store someone connects is the one they opened Shared library to set up
      if (!env.loadSettings().libraryStore) await r.assign("library", id);
      return r.state();
    },
  );
  ipcMain.handle("store:remove", async (_e, id: string) => {
    await r.remove(id);
    return r.state();
  });
  ipcMain.handle("store:assign", async (_e, role: StoreRole, id: string) => {
    await r.assign(role, id);
    return r.state();
  });
  ipcMain.handle("store:test", (_e, config: StoreConfig, keys?: StoreKeys) => r.test(config, keys));
}
