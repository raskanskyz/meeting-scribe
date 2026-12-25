import { app, ipcMain } from "electron";
import path from "node:path";
import { agentAccessInstalled, installAgentAccess } from "./agentInstall";

/** Settings can see whether the command and skill are installed and install
 *  them on request. Nothing is written until the person presses the button. */
export function registerAgentIpc(): void {
  ipcMain.handle("agent:status", async () => ({ installed: await agentAccessInstalled(app.getPath("home")) }));
  ipcMain.handle("agent:install", async () => {
    const done = await installAgentAccess({
      home: app.getPath("home"),
      exe: app.getPath("exe"),
      // query.js is built beside index.js, in the app bundle or the dev build
      script: path.join(app.getAppPath(), "out", "main", "query.js"),
    });
    return { installed: true, ...done };
  });
}
