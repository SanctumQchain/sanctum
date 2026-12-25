// Quantum Vault end to end, no real money: a LOCAL anvil fork of Robinhood Chain (rpc from contracts/foundry.toml),
// anvil's public development keys, the real USDG contract on the fork plus two mock tokens. Nothing is sent to the
// real chain.
//   (cd contracts && forge build) && node tools/vault-e2e.mjs
// Checks: tools/deploy-vault.mjs deploys and caps on the fork; deposits of ETH, real USDG, a mock $SANCQ1 and a token
// that takes a fee; withdrawals signed in JS (lib/vault.mjs) and sent by a relayer that pays the gas; a key change; replay
// and tampering refused; the depositor's EVM key moves nothing; withdrawals still work with deposits paused and caps at
// 0; the vault brought back from its 24 words alone; the books match the tokens held.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ethers } from "ethers";
import * as V from "../lib/vault.mjs";

const HERE = new URL("..", import.meta.url).pathname;
// a port nobody listens on: never talk to another program's anvil
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const PORT = +(process.env.VAULT_E2E_PORT || (await freePort()));
const LOCAL = `http://127.0.0.1:${PORT}`;
const FORK = process.env.FORK_URL || readFileSync(join(HERE, "contracts/foundry.toml"), "utf8").match(/^robinhood\s*=\s*"([^"]+)"/m)?.[1];
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
// anvil's well-known development keys (no value anywhere)
const KEYS = {
  admin: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  user: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  relayer: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
};
const tmp = mkdtempSync(join(tmpdir(), "sanctum-vault-"));
let anvil = null, failed = 0;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const artifact = (file, name) => JSON.parse(readFileSync(join(HERE, "contracts/out", file, `${name}.json`), "utf8"));
const run = (cmd, argv, env) => new Promise((res, rej) => {
  let out = "";
  const p = spawn(cmd, argv, { cwd: HERE, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  p.on("exit", (c) => (c ? rej(new Error(`${argv.join(" ")} failed:\n${out}`)) : res(out)));
});

try {
  if (!FORK) throw new Error("no robinhood rpc in contracts/foundry.toml");
  anvil = spawn("anvil", ["--fork-url", FORK, "--port", String(PORT), "--silent"], { stdio: "ignore" });
  let exited = false;
  anvil.on("exit", () => (exited = true));
  const provider = new ethers.JsonRpcProvider(LOCAL, 4663, { staticNetwork: true, cacheTimeout: -1 });
  for (let i = 0; ; i++) { if (exited) throw new Error(`anvil exited (port ${PORT} taken?)`); try { await provider.getBlockNumber(); break; } catch { if (i > 120) throw new Error("anvil did not start"); await sleep(500); } }
  if (exited) throw new Error("anvil exited");
  const chainId = Number(await provider.send("eth_chainId", []));
  const forkBlock = await provider.getBlockNumber();
  ok(chainId === 4663, `local anvil fork of Robinhood Chain on ${LOCAL} (chain ${chainId}, block ${forkBlock})`);

  const admin = new ethers.NonceManager(new ethers.Wallet(KEYS.admin, provider));
  const user = new ethers.NonceManager(new ethers.Wallet(KEYS.user, provider));
  const relayer = new ethers.NonceManager(new ethers.Wallet(KEYS.relayer, provider));
  const [userAddr, relayerAddr] = [await user.getAddress(), await relayer.getAddress()];
  const dest = ethers.Wallet.createRandom().address; // a fresh receiver; its key is thrown away
  const art = artifact("QuantumVault.sol", "QuantumVault");
  const iface = new ethers.Interface(art.abi);

  // ---- mock tokens: $SANCQ1 is not launched yet, and a token that keeps 2 % of every transfer
  const deploy = async (a, ...xs) => { const c = await new ethers.ContractFactory(a.abi, a.bytecode.object, admin).deploy(...xs); await c.waitForDeployment(); return c; };
  const sanc = await deploy(artifact("SanctumBridge.t.sol", "MockToken"), "SANCQ1", 18, 0);
  const taxed = await deploy(artifact("QuantumVault.t.sol", "VaultToken"), 18, 200);
  await (await sanc.mint(userAddr, ethers.parseUnits("1000000", 18))).wait();
  await (await taxed.mint(userAddr, ethers.parseUnits("100", 18))).wait();

  // ---- tools/deploy-vault.mjs on the fork, with an anvil key as admin (never the machine's keys)
  writeFileSync(join(tmp, "deployer.key"), KEYS.admin + "\n", { mode: 0o600 });
  const env = { SANCTUM_KEYS_DIR: tmp };
  const common = ["tools/deploy-vault.mjs", "--rpc", LOCAL, "--config", join(tmp, "vault.json"), "--sanc", await sanc.getAddress()];
  const plan = await run(process.execPath, common, env);
  ok(/plan only/.test(plan) && /EIP-1153 ok/.test(plan), "deploy-vault plan: EIP-1153 probe ok, nothing sent");
  const dep = await run(process.execPath, [...common, "--go"], env);
  process.stdout.write(dep.split("\n").filter((l) => l.startsWith("✓")).map((l) => "    " + l).join("\n") + "\n");
  const cfg = JSON.parse(readFileSync(join(tmp, "vault.json"), "utf8"));
  const vault = new ethers.Contract(cfg.contract, art.abi, provider);
  ok(await vault.depositsPaused(), `QuantumVault ${cfg.contract} deployed with deposits paused; caps ETH ${ethers.formatEther(await vault.capOf(ethers.ZeroAddress))}, USDG ${ethers.formatUnits(await vault.capOf(USDG), 6)}`);
  await run(process.execPath, [...common, "--deposits", "open", "--go"], env);
  admin.reset(); // the child process sent from the same account
  await (await vault.connect(admin).setCap(await taxed.getAddress(), ethers.parseUnits("1000", 18))).wait();
  ok(!(await vault.depositsPaused()), "deposits opened with deploy-vault --deposits open");

  // ---- real USDG for the user: find its balance slot on the fork (like forge's deal)
  const usdg = new ethers.Contract(USDG, ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)", "function decimals() view returns (uint8)"], provider);
  const want = 5_000n * 10n ** 6n;
  const slotFor = (base) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [userAddr, base]));
  let found = null;
  for (const base of [...Array(120).keys()].map(BigInt).concat([0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n])) {
    const slot = slotFor(base), before = await provider.getStorage(USDG, slot);
    await provider.send("anvil_setStorageAt", [USDG, slot, ethers.toBeHex(want, 32)]);
    if ((await usdg.balanceOf(userAddr)) === want) { found = base; break; }
    await provider.send("anvil_setStorageAt", [USDG, slot, before]);
  }
  ok(found !== null, `real USDG (${USDG.slice(0, 10)}…, ${await usdg.decimals()} decimals) given to the user on the fork (balance slot ${found})`);

  // ---- the vault: 24 words made here, key 0, its id
  const secret = V.newVaultSecret(), words = V.secretToWords(secret);
  const where = { chainId, contract: cfg.contract };
  const vlt = V.deriveVault(secret, where);
  ok(vlt.vaultId === await vault.vaultIdOf(vlt.firstKeyHash, vlt.salt), `vault id from 24 words matches the contract (${vlt.vaultId.slice(0, 18)}…)`);

  // ---- deposits (the user's wallet)
  const send = async (w, to, data, value = 0n) => (await (await w.sendTransaction({ to, data, value })).wait());
  await send(user, cfg.contract, V.encode.openAndDeposit(vlt.firstKeyHash, vlt.salt, V.ETH, ethers.parseEther("1.5")), ethers.parseEther("1.5"));
  await send(user, USDG, V.encode.approve(cfg.contract, ethers.MaxUint256));
  await send(user, cfg.contract, V.encode.deposit(vlt.vaultId, USDG, 250n * 10n ** 6n));
  await (await sanc.connect(user).approve(cfg.contract, ethers.MaxUint256)).wait();
  await send(user, cfg.contract, V.encode.deposit(vlt.vaultId, await sanc.getAddress(), ethers.parseUnits("1000", 18)));
  await (await taxed.connect(user).approve(cfg.contract, ethers.MaxUint256)).wait();
  await send(user, cfg.contract, V.encode.deposit(vlt.vaultId, await taxed.getAddress(), ethers.parseUnits("100", 18)));
  const balOf = async (t) => vault.balanceOf(vlt.vaultId, t);
  ok(await balOf(V.ETH) === ethers.parseEther("1.5") && await balOf(USDG) === 250n * 10n ** 6n && await balOf(await sanc.getAddress()) === ethers.parseUnits("1000", 18),
    "deposited 1.5 ETH, 250 USDG (real contract), 1,000 SANCQ1 (mock)");
  ok(await balOf(await taxed.getAddress()) === ethers.parseUnits("98", 18), "a token that keeps 2 %: 100 sent, 98 credited (what arrived)");

  // ---- withdrawals: signed in JS, checked against the contract's digest, sent by someone else
  const state = async () => V.decodeVault(await provider.call({ to: cfg.contract, data: V.encode.vaults(vlt.vaultId) }));
  const gas = [];
  async function withdraw(by, { token, amount, to }, label, v = vlt) {
    const st = await state();
    const w = V.signWithdrawal(v, { nonce: st.nonce, token, amount, to, keyHash: st.keyHash });
    const onChain = await vault.withdrawDigest(v.vaultId, w.token, w.amount, w.to, w.nextKeyHash);
    if (onChain !== w.digest) throw new Error("digest differs from the contract's");
    const rc = await send(by, cfg.contract, w.data);
    const out = V.withdrawOutcome(rc, cfg.contract);
    gas.push([label, rc.gasUsed]);
    return { w, rc, out };
  }
  const r0 = await withdraw(relayer, { token: USDG, amount: 100n * 10n ** 6n, to: dest }, "100 USDG");
  ok(r0.out === "paid" && await usdg.balanceOf(dest) === 100n * 10n ** 6n, `key #0: 100 USDG to a fresh address, sent and paid for by the relayer ${relayerAddr.slice(0, 10)}… (gas ${r0.rc.gasUsed})`);
  ok((await state()).nonce === 1 && (await state()).keyHash === V.toHex(V.oneTimeKey(vlt.vk, 1).keyHash), "the vault moved on to key #1");
  const r1 = await withdraw(user, { token: V.ETH, amount: 0n, to: V.ZERO_ADDRESS }, "key change only");
  ok(r1.out === "rotated" && (await state()).nonce === 2, `key #1: a key change only, sent from the user's own wallet (gas ${r1.rc.gasUsed})`);
  const ethBefore = await provider.getBalance(dest);
  const r2 = await withdraw(relayer, { token: V.ETH, amount: ethers.parseEther("0.5"), to: dest }, "0.5 ETH");
  ok(r2.out === "paid" && (await provider.getBalance(dest)) - ethBefore === ethers.parseEther("0.5"), `key #2: 0.5 ETH out (gas ${r2.rc.gasUsed})`);

  // ---- what must fail
  const revertOf = async (from, data) => {
    try { await provider.call({ from, to: cfg.contract, data }); return "no revert"; }
    catch (e) { const d = e?.data || e?.info?.error?.data; try { return iface.parseError(d).name; } catch { return String(d || e.shortMessage || e.message); } }
  };
  ok(await revertOf(relayerAddr, r0.w.data) === "BadSignature", "replaying the first signed withdrawal: refused (BadSignature, the vault is on another key)");
  const moved = V.encode.withdraw({ ...r2.w, nextKeyHash: V.toHex(V.oneTimeKey(vlt.vk, 4).keyHash) });
  ok(await revertOf(relayerAddr, moved) === "BadSignature", "the last signature with another next key: refused (BadSignature)");
  const st3 = await state();
  const fresh = V.signWithdrawal(vlt, { nonce: st3.nonce, token: USDG, amount: 10n * 10n ** 6n, to: dest, keyHash: st3.keyHash });
  for (const [what, patch] of [["amount", { amount: 150n * 10n ** 6n }], ["receiver", { to: relayerAddr }], ["token", { token: V.ETH }]])
    ok(await revertOf(relayerAddr, V.encode.withdraw({ ...fresh, ...patch })) === "BadSignature", `a signed withdrawal with its ${what} changed: refused`);
  const junk = V.encode.withdraw({ vaultId: vlt.vaultId, token: V.ETH, amount: ethers.parseEther("1"), to: userAddr, nextKeyHash: V.toHex(V.keccak("mine")), seed: V.toHex(V.keccak("seed")), sig: Array(67).fill(V.toHex(V.keccak("junk"))) });
  ok(await revertOf(userAddr, junk) === "BadSignature" && await revertOf(await admin.getAddress(), junk) === "BadSignature", "the depositor's and the admin's EVM keys move nothing");

  // ---- the admin pauses deposits and caps USDG at 0: withdrawals go on
  await (await vault.connect(admin).setDepositsPaused(true)).wait();
  await (await vault.connect(admin).setCap(USDG, 0)).wait();
  ok(await revertOf(userAddr, V.encode.deposit(vlt.vaultId, USDG, 1n)) === "DepositsPaused", "deposits paused by the admin: a new deposit is refused");
  const r3 = await withdraw(relayer, { token: await sanc.getAddress(), amount: ethers.parseUnits("300", 18), to: dest }, "300 SANCQ1 (mock)");
  const r4 = await withdraw(relayer, { token: USDG, amount: 150n * 10n ** 6n, to: dest }, "150 USDG");
  ok(r3.out === "paid" && r4.out === "paid" && await usdg.balanceOf(dest) === 250n * 10n ** 6n, "with deposits paused and the USDG cap at 0: 300 SANCQ1 and the last 150 USDG still came out");
  const r5 = await withdraw(relayer, { token: await taxed.getAddress(), amount: ethers.parseUnits("98", 18), to: dest }, "98 fee token");
  ok(r5.out === "paid" && await taxed.balanceOf(dest) === ethers.parseUnits("96.04", 18), "the fee token: 98 out, the receiver got 96.04 (the token kept its 2 % again)");

  // ---- brought back from the 24 words alone: vault id and key number come from the chain
  const back = V.deriveVault(V.wordsToSecret(words), where);
  ok(back.vaultId === vlt.vaultId, "24 words → the same vault id");
  const left = await balOf(V.ETH);
  const r6 = await withdraw(relayer, { token: V.ETH, amount: left, to: dest }, "last 1 ETH", back);
  ok(r6.out === "paid" && await balOf(V.ETH) === 0n, `restored from the words, key #${r6.w.nonce} took the last ${ethers.formatEther(left)} ETH out`);

  // ---- a payout that does not go through uses the key, keeps the funds
  const rej = await withdraw(relayer, { token: USDG, amount: 1n, to: dest }, "more than held (fails softly)");
  ok(rej.out === "failed" && (await state()).nonce === r6.w.nonce + 2, "asking for more than the vault holds: WithdrawFailed, the key is used, nothing moves");

  // ---- the books
  const tokens = [V.ETH, USDG, await sanc.getAddress(), await taxed.getAddress()];
  let books = true;
  for (const t of tokens) {
    const held = await vault.totalHeld(t);
    const real = t === V.ETH ? await provider.getBalance(cfg.contract) : await new ethers.Contract(t, ["function balanceOf(address) view returns (uint256)"], provider).balanceOf(cfg.contract);
    if (held !== await balOf(t) || real !== held) books = false;
  }
  ok(books, `the books match what the contract holds (700 SANCQ1 left, ${ethers.formatUnits(await balOf(await sanc.getAddress()), 18)})`);

  console.log("\n  gas per transaction on the fork (anvil counts no Arbitrum L1 data fee):");
  for (const [l, g] of gas) console.log(`    ${l.padEnd(32)} ${g}`);
} catch (e) {
  failed++;
  console.log("✗", e.stack || e.message);
} finally {
  if (anvil) anvil.kill();
  rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
}
