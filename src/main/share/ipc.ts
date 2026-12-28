import { app, ipcMain, shell, type BrowserWindow } from "electron";
import path from "node:path";
import type { RecordingMeta, SharingMode, Settings } from "../../shared/types";
import { removeImageCopies } from "../screenContext";
import { storeRegistry } from "../store/ipc";
import { createSharing, type Sharing } from "./sharing";

/** how often the shared library is read for new and removed meetings */
const POLL_MS = 60_000;

let instance: Sharing | null = null;

/** The sharing state of this app; created by registerShareIpc */
export function sharing(): Sharing {
  if (!instance) throw new Error("sharing is not set up yet");
  return instance;
}

const MODES: readonly SharingMode[] = ["local", "shared", "both"];
export const isSharingMode = (v: unknown): v is SharingMode => MODES.includes(v as SharingMode);

export function registerShareIpc(
  win: BrowserWindow,
  env: { loadSettings(): Settings; saveSettings(patch: Partial<Settings>): Promise<Settings> },
): Sharing {
  const s = createSharing({
    loadSettings: env.loadSettings,
    saveSettings: env.saveSettings,
    libraryStore: async () => (await storeRegistry()?.forRole("library")) ?? null,
    mirrorsDir: path.join(app.getPath("userData"), "library"),
    // pictures copied out of the folder for a summary or a question in
    // progress go with it
    trash: async (dir) => {
      await shell.trashItem(dir);
      await removeImageCopies(dir);
    },
    appVersion: app.getVersion(),
    changed: () => {
      if (!win.isDestroyed()) win.webContents.send("library:changed");
    },
  });
  instance = s;

  ipcMain.handle("share:state", (_e, id: string) => s.state(id));
  ipcMain.handle("share:set", (_e, id: string, mode: unknown) => {
    if (!isSharingMode(mode)) throw new Error("Unknown sharing choice.");
    return s.set(id, mode);
  });
  ipcMain.handle("library:saveCopy", (_e, id: string): Promise<RecordingMeta> => s.saveCopy(id));
  ipcMain.handle("library:refresh", async () => {
    await s.poll({ full: true });
    return s.lastError();
  });
  ipcMain.handle("library:error", () => s.lastError());

  s.startPolling(POLL_MS);
  app.on("will-quit", () => s.stop());
  return s;
}
