import { execFile } from "node:child_process";
import { powerMonitor } from "electron";
import { promisify } from "node:util";

const run = promisify(execFile);

/** True while macOS asks apps to do less: a serious or critical thermal state,
 *  or Low Power Mode. Electron reports the first; Low Power Mode is read from
 *  pmset, which prints it only on Macs that have the mode. */
export async function machineIsHot(): Promise<boolean> {
  const thermal = powerMonitor.getCurrentThermalState();
  if (thermal === "serious" || thermal === "critical") return true;
  try {
    const { stdout } = await run("/usr/bin/pmset", ["-g"]);
    return /^\s*lowpowermode\s+1\b/m.test(stdout);
  } catch {
    return false;
  }
}
