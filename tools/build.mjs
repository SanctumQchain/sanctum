// Bundle the shared crypto for the browser. Run after changing anything in lib/.
import { build } from "esbuild";
const common = { bundle: true, format: "esm", minify: true, target: "es2022", platform: "browser", legalComments: "none" };
await build({ ...common, entryPoints: ["lib/client.mjs"], outfile: "public/vendor/sanctum.js" });
await build({ ...common, entryPoints: ["lib/argon-entry.mjs"], outfile: "public/vendor/argon2.js" });
await build({ ...common, entryPoints: ["lib/three-entry.mjs"], outfile: "public/vendor/three.js" });
await build({ ...common, entryPoints: ["lib/qr-entry.mjs"], outfile: "public/vendor/qr.js" });
await build({ ...common, entryPoints: ["lib/keccak-entry.mjs"], outfile: "public/vendor/keccak.js" });
await build({ ...common, entryPoints: ["lib/evm-wallet.mjs"], outfile: "public/vendor/evm-wallet.js" });
await build({ ...common, entryPoints: ["lib/ai/browser-entry.mjs"], outfile: "public/vendor/sanctum-ai.js" });
await build({ ...common, entryPoints: ["lib/qday-entry.mjs"], outfile: "public/vendor/qday.js" });
await build({ ...common, entryPoints: ["lib/vault.mjs"], outfile: "public/vendor/vault.js" });
await build({ ...common, entryPoints: ["lib/release-entry.mjs"], outfile: "public/vendor/release.js" });
console.log("built public/vendor/sanctum.js + argon2.js + three.js + qr.js + keccak.js + evm-wallet.js + sanctum-ai.js + qday.js + vault.js + release.js");
