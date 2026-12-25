// Single site config. CA stays empty until the owner launches the token (then: "Announced at launch" disappears).
import { readFileSync, existsSync } from "node:fs";
// SITE_CONFIG_FILE points tests at another copy
const FILE = process.env.SITE_CONFIG_FILE ? new URL("file://" + process.env.SITE_CONFIG_FILE) : new URL("../config/site.json", import.meta.url);
export function siteConfig(local) {
  const c = JSON.parse(readFileSync(FILE, "utf8"));
  const fill = (u) => (c.ca && u ? u.replace("{ca}", c.ca) : "");
  // the bridge contract once tools/deploy-bridge.mjs has put it on chain (config/bridge-<chainId>.json, public anyway)
  const bf = new URL(`../config/bridge-${c.chainId || 4663}.json`, import.meta.url);
  const b = existsSync(bf) ? JSON.parse(readFileSync(bf, "utf8")) : null;
  // the Quantum Vault once tools/deploy-vault.mjs has put it on chain (config/vault-<chainId>.json)
  const vf = new URL(`../config/vault-${c.chainId || 4663}.json`, import.meta.url);
  const v = existsSync(vf) ? JSON.parse(readFileSync(vf, "utf8")) : null;
  return {
    ...c, buyUrl: fill(c.buyUrl), chartUrl: fill(c.chartUrl), local: !!local,
    bridge: b ? { contract: b.contract, chainId: b.chainId } : null,
    vault: v ? { contract: v.contract, chainId: v.chainId } : null,
  };
}
