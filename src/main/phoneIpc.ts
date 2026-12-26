import { app, ipcMain, type BrowserWindow } from "electron";
import path from "node:path";
import { createPhoneLink, readMacInfo, type PhoneLink } from "./phoneLink";
import type { PhoneIngest } from "./phoneReceiver";
import type { Store } from "./store/types";
import type { PhoneAwayRoute, PhonePairing, PhoneStatus, StoreKeys } from "../shared/types";

/** a pairing code stays on screen this long, then the window hides it */
export const PAIRING_SHOWN_MS = 60_000;

let link: PhoneLink | null = null;

export interface PhoneIpcOptions {
  win: BrowserWindow;
  ingest: PhoneIngest;
  awayStore: () => Promise<Store | null>;
  awayRoute: () => Promise<PhoneAwayRoute | null | undefined>;
  saveAwayRoute: (id: string, keys: StoreKeys) => Promise<void>;
  disableAwayRoute: () => Promise<void>;
  /** the window's capture protection as Settings has it */
  restoreProtection: () => void;
}

export function registerPhoneIpc(o: PhoneIpcOptions): void {
  const { win } = o;
  const send = (channel: string, payload?: unknown) => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  };
  let hideTimer: NodeJS.Timeout | undefined;

  link = createPhoneLink({
    dir: path.join(app.getPath("userData"), "phone"),
    mac: readMacInfo,
    exe: app.getPath("exe"),
    downloadsDir: app.getPath("downloads"),
    onChange: () => send("phone:changed"),
    awayStore: o.awayStore,
    awayRoute: o.awayRoute,
    ingest: async (req) => {
      const r = await o.ingest(req);
      // the list is on screen all the time and learns of this recording here
      if (!r.duplicate) send("phone:recording", { id: r.id });
      return r;
    },
  });

  ipcMain.handle("phone:status", (): Promise<PhoneStatus> => link!.status());

  // The code is a credential for as long as the phone has not used it, so the
  // window is kept out of screen shares and recordings while it is shown,
  // whatever Settings says about hiding the window.
  ipcMain.handle("phone:pair", async (): Promise<PhonePairing> => {
    if (!win.isDestroyed()) win.setContentProtection(true);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(o.restoreProtection, PAIRING_SHOWN_MS + 5_000);
    try {
      return await link!.pair();
    } catch (e) {
      clearTimeout(hideTimer);
      o.restoreProtection();
      throw e;
    }
  });
  ipcMain.handle("phone:pairHidden", () => {
    clearTimeout(hideTimer);
    o.restoreProtection();
  });
  ipcMain.handle("phone:unpair", (_e, id: string) => link!.unpair(String(id)));
  ipcMain.handle("phone:setPickup", (_e, on: boolean) => link!.setPickup(!!on));
  ipcMain.handle("phone:saveAwayRoute", async (_e, id: string, keys: StoreKeys) => {
    await o.saveAwayRoute(String(id), keys);
    send("phone:changed");
  });
  ipcMain.handle("phone:disableAwayRoute", async () => {
    await o.disableAwayRoute();
    send("phone:changed");
  });

  void link.start().catch(() => {});
}

export async function stopPhoneLink(): Promise<void> {
  await link?.stop();
}
