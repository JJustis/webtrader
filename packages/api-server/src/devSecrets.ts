import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface DevSecrets {
  jwtSecret: string;
  masterEncryptionKey: string;
}

// Random secrets for this installation, created on first run and kept in
// the user's profile, outside the project folder. Deleting the file logs
// everyone out and makes stored Alpaca keys unreadable.
export function loadDevSecrets(file = join(homedir(), ".cpptrader", "secrets.json")): DevSecrets {
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    const fresh: DevSecrets = {
      jwtSecret: randomBytes(32).toString("hex"),
      masterEncryptionKey: randomBytes(32).toString("hex"),
    };
    writeFileSync(file, JSON.stringify(fresh), { mode: 0o600, flag: "wx" });
  }
  return JSON.parse(readFileSync(file, "utf-8")) as DevSecrets;
}
