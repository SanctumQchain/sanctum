// SPDX-License-Identifier: BSD-3-Clause
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {QuantumVault} from "../src/QuantumVault.sol";

/// Test-side W-OTS signer, written apart from the contract's verifier, with the key derivation of lib/vault.mjs.
library Wots {
    struct Key {
        uint256 index;
        bytes32 seed;
        bytes32[67] sk;
        bytes32 keyHash;
    }

    function vaultKey(bytes32 secret, uint256 chainId, address c, uint256 number) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("sanctum/vault/v1/vault", secret, chainId, c, number));
    }

    function salt(bytes32 vk) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("sanctum/vault/v1/salt", vk));
    }

    function step(bytes32 seed, uint256 c, uint256 j, bytes32 x) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked((seed & ~bytes32(uint256(0xffff))) | bytes32((c << 8) | j), x));
    }

    function chain(bytes32 seed, uint256 c, uint256 from, uint256 to, bytes32 x) internal pure returns (bytes32) {
        for (uint256 j = from; j < to; j++) x = step(seed, c, j, x);
        return x;
    }

    function key(bytes32 vk, uint256 index) internal pure returns (Key memory k) {
        bytes32 ks = keccak256(abi.encodePacked("sanctum/vault/v1/key", vk, index));
        k.index = index;
        k.seed = keccak256(abi.encodePacked("sanctum/vault/v1/pub", ks));
        bytes32[67] memory pk;
        for (uint256 c = 0; c < 67; c++) {
            k.sk[c] = keccak256(abi.encodePacked("sanctum/vault/v1/sk", ks, c));
            pk[c] = chain(k.seed, c, 0, 15, k.sk[c]);
        }
        k.keyHash = keccak256(abi.encodePacked(k.seed, pk));
    }

    function digits(bytes32 digest) internal pure returns (uint256[67] memory d) {
        uint256 cs;
        for (uint256 i = 0; i < 64; i++) {
            d[i] = (uint256(digest) >> (252 - 4 * i)) & 15;
            cs += 15 - d[i];
        }
        d[64] = (cs >> 8) & 15;
        d[65] = (cs >> 4) & 15;
        d[66] = cs & 15;
    }

    function sign(bytes32 digest, Key memory k) internal pure returns (bytes32[67] memory sig) {
        uint256[67] memory d = digits(digest);
        for (uint256 c = 0; c < 67; c++) sig[c] = chain(k.seed, c, 0, d[c], k.sk[c]);
    }
}

contract VaultToken {
    uint256 public feeBps; // fee the token itself takes on every transfer
    uint8 public decimals;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(uint8 d, uint256 fee) {
        decimals = d;
        feeBps = fee;
    }

    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external virtual returns (bool) { _move(msg.sender, to, a); return true; }
    function transferFrom(address f, address to, uint256 a) external virtual returns (bool) {
        allowance[f][msg.sender] -= a;
        _move(f, to, a);
        return true;
    }
    function _move(address f, address to, uint256 a) internal {
        balanceOf[f] -= a;
        balanceOf[to] += a - (a * feeBps) / 10_000;
    }
}

/// transfer and transferFrom return nothing (USDT style)
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function transfer(address to, uint256 a) external { balanceOf[msg.sender] -= a; balanceOf[to] += a; }
    function transferFrom(address f, address to, uint256 a) external { balanceOf[f] -= a; balanceOf[to] += a; }
}

/// takes deposits, then refuses payouts: mode 1 returns false, mode 2 reverts, mode 3 burns all gas
contract RefusingToken is VaultToken {
    uint256 public mode;
    constructor() VaultToken(18, 0) {}
    function setMode(uint256 m) external { mode = m; }
    function transfer(address to, uint256 a) external override returns (bool) {
        if (mode == 1) return false;
        if (mode == 2) revert("refused");
        if (mode == 3) while (true) {}
        _move(msg.sender, to, a);
        return true;
    }
}

/// calls back into the vault from transfer / transferFrom and records what the vault answered
contract ReentrantToken is VaultToken {
    QuantumVault public vault;
    bytes public payload; // used from transferFrom (deposit path)
    bytes32 public vaultId;
    bytes4 public seen;
    bool public onTransfer;
    bool public onTransferFrom;
    constructor() VaultToken(18, 0) {}
    function arm(QuantumVault v, bytes32 id, bytes calldata p, bool t, bool tf) external {
        vault = v; vaultId = id; payload = p; onTransfer = t; onTransferFrom = tf;
    }
    function _reenter(bytes memory p) internal {
        (bool ok, bytes memory ret) = address(vault).call(p);
        seen = ok ? bytes4(0xffffffff) : bytes4(ret);
    }
    function transfer(address to, uint256 a) external override returns (bool) {
        if (onTransfer) {
            onTransfer = false;
            bytes32[67] memory zero;
            _reenter(abi.encodeCall(QuantumVault.withdraw, (vaultId, address(this), 1, address(this), bytes32(uint256(1)), bytes32(0), zero)));
        }
        _move(msg.sender, to, a);
        return true;
    }
    function transferFrom(address f, address to, uint256 a) external override returns (bool) {
        if (onTransferFrom) { onTransferFrom = false; _reenter(payload); }
        allowance[f][msg.sender] -= a;
        _move(f, to, a);
        return true;
    }
}

contract EthRejecter {
    receive() external payable { revert("no"); }
}

contract EthReenterer {
    QuantumVault public vault;
    bytes32 public vaultId;
    bytes4 public seen;
    function arm(QuantumVault v, bytes32 id) external { vault = v; vaultId = id; }
    receive() external payable {
        if (address(vault) == address(0)) return;
        bytes32[67] memory zero;
        (bool ok, bytes memory ret) = address(vault).call(
            abi.encodeCall(QuantumVault.withdraw, (vaultId, address(0), 1, address(this), bytes32(uint256(1)), bytes32(0), zero))
        );
        seen = ok ? bytes4(0xffffffff) : bytes4(ret);
    }
}

contract QuantumVaultTest is Test {
    QuantumVault vault;
    VaultToken usdg;
    address alice = address(0xA11CE); // deposits; think of her EVM key as broken
    address relayer = address(0x5E1A7); // sends signed withdrawals and pays the gas
    address bob = address(0xB0B);
    bytes32 constant SECRET = keccak256("QuantumVaultTest secret A");
    bytes32 vk;
    bytes32 salt;
    bytes32 id;
    bytes32 constant TAG = keccak256("SANCTUM QuantumVault v1: withdraw");

    struct Signed {
        bytes32 next;
        bytes32 seed;
        bytes32[67] sig;
    }

    function setUp() public {
        vm.chainId(4663);
        vault = new QuantumVault(address(this));
        usdg = new VaultToken(6, 0);
        vault.setCap(address(0), 1_000 ether);
        vault.setCap(address(usdg), 1_000_000e6);
        vk = Wots.vaultKey(SECRET, block.chainid, address(vault), 0);
        salt = Wots.salt(vk);
        id = vault.vaultIdOf(Wots.key(vk, 0).keyHash, salt);
        vm.deal(alice, 100 ether);
        usdg.mint(alice, 10_000e6);
        vm.prank(alice);
        usdg.approve(address(vault), type(uint256).max);
    }

    // ------------------------------------------------------------ helpers

    function _digest(QuantumVault v, bytes32 vid, uint256 nonce, address token, uint256 amount, address to, bytes32 next)
        internal
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(TAG, block.chainid, address(v), vid, nonce, token, amount, to, next));
    }

    /// key `nonce` of `vkey` signs (token, amount, to) for vault `vid` on `v`, naming key nonce + 1 as the next one
    function _sign(QuantumVault v, bytes32 vkey, bytes32 vid, uint256 nonce, address token, uint256 amount, address to)
        internal
        view
        returns (Signed memory s)
    {
        Wots.Key memory k = Wots.key(vkey, nonce);
        s.next = Wots.key(vkey, nonce + 1).keyHash;
        s.seed = k.seed;
        s.sig = Wots.sign(_digest(v, vid, nonce, token, amount, to, s.next), k);
    }

    function _sign(uint256 nonce, address token, uint256 amount, address to) internal view returns (Signed memory) {
        return _sign(vault, vk, id, nonce, token, amount, to);
    }

    function _send(bytes32 vid, address token, uint256 amount, address to, Signed memory s) internal returns (bool) {
        vm.prank(relayer);
        return vault.withdraw(vid, token, amount, to, s.next, s.seed, s.sig);
    }

    function _openEth(uint256 amount) internal {
        vm.prank(alice);
        vault.openAndDeposit{value: amount}(Wots.key(vk, 0).keyHash, salt, address(0), amount);
    }

    function _openUsdg(uint256 amount) internal {
        vm.prank(alice);
        vault.openAndDeposit(Wots.key(vk, 0).keyHash, salt, address(usdg), amount);
    }

    function _nonce(bytes32 vid) internal view returns (uint64 n) {
        (, n,) = vault.vaults(vid);
    }

    function _key(bytes32 vid) internal view returns (bytes32 k) {
        (k,,) = vault.vaults(vid);
    }

    // ------------------------------------------------------------ opening and deposits

    function test_vaultIdAndOpen() public {
        bytes32 first = Wots.key(vk, 0).keyHash;
        assertEq(id, keccak256(abi.encode(uint256(4663), address(vault), first, salt)));
        vm.expectEmit(true, false, false, true);
        emit QuantumVault.Opened(id, first, salt);
        assertEq(vault.open(first, salt), id);
        (bytes32 k, uint64 n, bool e) = vault.vaults(id);
        assertEq(k, first);
        assertEq(n, 0);
        assertTrue(e);
        vm.expectRevert(QuantumVault.ZeroKey.selector);
        vault.open(bytes32(0), salt);
    }

    function test_openAgainChangesNothingAfterRotation() public {
        _openEth(1 ether);
        assertTrue(_send(id, address(0), 0, address(0), _sign(0, address(0), 0, address(0))));
        bytes32 k1 = Wots.key(vk, 1).keyHash;
        assertEq(_key(id), k1);
        vault.open(Wots.key(vk, 0).keyHash, salt); // anyone, any time: the vault keeps its current key
        assertEq(_key(id), k1);
        assertEq(_nonce(id), 1);
    }

    function test_depositNeedsAnOpenVault() public {
        vm.prank(alice);
        vm.expectRevert(QuantumVault.NoVault.selector);
        vault.deposit{value: 1 ether}(keccak256("nobody"), address(0), 1 ether);
    }

    function test_depositChecks() public {
        _openEth(1 ether);
        vm.startPrank(alice);
        vm.expectRevert(QuantumVault.BadAmount.selector);
        vault.deposit{value: 1 ether}(id, address(0), 2 ether); // value must equal amount
        vm.expectRevert(QuantumVault.BadAmount.selector);
        vault.deposit{value: 1}(id, address(usdg), 5e6); // no ETH with a token
        vm.expectRevert(QuantumVault.BadAmount.selector);
        vault.deposit(id, address(usdg), 0);
        vm.expectRevert(); // a token without code
        vault.deposit(id, address(0xDEAD), 1);
        vm.stopPrank();
        (bool ok,) = address(vault).call{value: 1 ether}(""); // plain ETH has no vault
        assertFalse(ok);
    }

    function test_anyoneDepositsAndBalancesAdd() public {
        _openUsdg(1_000e6);
        usdg.mint(bob, 50e6);
        vm.startPrank(bob);
        usdg.approve(address(vault), type(uint256).max);
        vm.expectEmit(true, true, true, true);
        emit QuantumVault.Deposited(id, address(usdg), bob, 50e6);
        assertEq(vault.deposit(id, address(usdg), 50e6), 50e6);
        vm.stopPrank();
        assertEq(vault.balanceOf(id, address(usdg)), 1_050e6);
        assertEq(vault.totalHeld(address(usdg)), 1_050e6);
    }

    function test_feeOnTransferTokenIsCreditedWhatArrived() public {
        VaultToken taxed = new VaultToken(18, 200); // 2 %
        vault.setCap(address(taxed), type(uint248).max);
        taxed.mint(alice, 100e18);
        vm.startPrank(alice);
        taxed.approve(address(vault), type(uint256).max);
        (, uint256 got) = vault.openAndDeposit(Wots.key(vk, 0).keyHash, salt, address(taxed), 100e18);
        vm.stopPrank();
        assertEq(got, 98e18);
        assertEq(vault.balanceOf(id, address(taxed)), 98e18);
        assertEq(taxed.balanceOf(address(vault)), 98e18);
        assertTrue(_send(id, address(taxed), 98e18, bob, _sign(0, address(taxed), 98e18, bob)));
        assertEq(taxed.balanceOf(bob), 96.04e18); // the token takes its fee again on the way out
        assertEq(vault.balanceOf(id, address(taxed)), 0);
        assertEq(vault.totalHeld(address(taxed)), 0);
    }

    function test_noReturnTokenWorksBothWays() public {
        NoReturnToken t = new NoReturnToken();
        vault.setCap(address(t), type(uint248).max);
        t.mint(alice, 10e18);
        vm.prank(alice);
        vault.openAndDeposit(Wots.key(vk, 0).keyHash, salt, address(t), 10e18);
        assertTrue(_send(id, address(t), 4e18, bob, _sign(0, address(t), 4e18, bob)));
        assertEq(t.balanceOf(bob), 4e18);
        assertEq(vault.balanceOf(id, address(t)), 6e18);
    }

    // ------------------------------------------------------------ withdrawals

    function test_ethWithdrawalSentByARelayer() public {
        _openEth(2 ether);
        Signed memory s = _sign(0, address(0), 0.5 ether, bob);
        uint256 relayerBefore = relayer.balance;
        vm.expectEmit(true, true, false, true);
        emit QuantumVault.KeyUsed(id, 0, s.next);
        vm.expectEmit(true, true, true, true);
        emit QuantumVault.Withdrawn(id, 0, address(0), bob, 0.5 ether);
        assertTrue(_send(id, address(0), 0.5 ether, bob, s));
        assertEq(bob.balance, 0.5 ether);
        assertEq(relayer.balance, relayerBefore); // the relayer gets nothing, it only paid gas
        assertEq(vault.balanceOf(id, address(0)), 1.5 ether);
        assertEq(vault.totalHeld(address(0)), 1.5 ether);
        assertEq(address(vault).balance, 1.5 ether);
        assertEq(_nonce(id), 1);
        assertEq(_key(id), Wots.key(vk, 1).keyHash);
    }

    function test_tokenWithdrawalsInARow() public {
        _openUsdg(1_000e6);
        for (uint256 n = 0; n < 3; n++) assertTrue(_send(id, address(usdg), 100e6, bob, _sign(n, address(usdg), 100e6, bob)));
        assertEq(usdg.balanceOf(bob), 300e6);
        assertEq(vault.balanceOf(id, address(usdg)), 700e6);
        assertEq(_nonce(id), 3);
    }

    function test_keyChangeOnly() public {
        _openUsdg(500e6);
        Signed memory s = _sign(0, address(0), 0, address(0));
        assertTrue(_send(id, address(0), 0, address(0), s));
        assertEq(_nonce(id), 1);
        assertEq(vault.balanceOf(id, address(usdg)), 500e6);
        assertTrue(_send(id, address(usdg), 500e6, bob, _sign(1, address(usdg), 500e6, bob)));
        assertEq(usdg.balanceOf(bob), 500e6);
    }

    function test_digestMatchesTheContract() public {
        _openEth(1 ether);
        bytes32 next = Wots.key(vk, 1).keyHash;
        assertEq(vault.withdrawDigest(id, address(usdg), 7, bob, next), _digest(vault, id, 0, address(usdg), 7, bob, next));
    }

    function test_noEllipticCurveKeyCanMoveFunds() public {
        _openEth(3 ether);
        bytes32[67] memory junk;
        // the depositor, the admin and a stranger all hold EVM keys; none of them is a signature
        address[3] memory who = [alice, address(this), relayer];
        for (uint256 i = 0; i < 3; i++) {
            vm.prank(who[i]);
            vm.expectRevert(QuantumVault.BadSignature.selector);
            vault.withdraw(id, address(0), 3 ether, who[i], keccak256("next"), bytes32(0), junk);
        }
        assertEq(vault.balanceOf(id, address(0)), 3 ether);
    }

    function test_reusedKeyIsRejected() public {
        _openEth(2 ether);
        Signed memory s = _sign(0, address(0), 1 ether, bob);
        assertTrue(_send(id, address(0), 1 ether, bob, s));
        // the same signed call again: its next key is now the current key
        vm.expectRevert(QuantumVault.BadNextKey.selector);
        _send(id, address(0), 1 ether, bob, s);
        // the old signature with another next key: the digest no longer matches
        Signed memory moved = s;
        moved.next = Wots.key(vk, 2).keyHash;
        vm.expectRevert(QuantumVault.BadSignature.selector);
        _send(id, address(0), 1 ether, bob, moved);
        // key 0 signing a fresh message for nonce 1
        Wots.Key memory k0 = Wots.key(vk, 0);
        Signed memory again;
        again.next = Wots.key(vk, 2).keyHash;
        again.seed = k0.seed;
        again.sig = Wots.sign(_digest(vault, id, 1, address(0), 1 ether, bob, again.next), k0);
        vm.expectRevert(QuantumVault.BadSignature.selector);
        _send(id, address(0), 1 ether, bob, again);
        // naming the current key as the next one
        Signed memory same = _sign(1, address(0), 0, address(0));
        same.next = Wots.key(vk, 1).keyHash;
        vm.expectRevert(QuantumVault.BadNextKey.selector);
        _send(id, address(0), 0, address(0), same);
        assertEq(bob.balance, 1 ether);
    }

    function test_zeroReceiverAndZeroNextKey() public {
        _openEth(1 ether);
        Signed memory s = _sign(0, address(0), 1 ether, address(0));
        vm.expectRevert(QuantumVault.ZeroAddress.selector);
        _send(id, address(0), 1 ether, address(0), s);
        Signed memory z = _sign(0, address(0), 0, address(0));
        z.next = bytes32(0);
        vm.expectRevert(QuantumVault.BadNextKey.selector);
        _send(id, address(0), 0, address(0), z);
        vm.expectRevert(QuantumVault.NoVault.selector);
        _send(keccak256("none"), address(0), 0, address(0), z);
    }

    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_wrongSignatureReverts(uint8 part, bytes32 junk) public {
        _openEth(1 ether);
        Signed memory s = _sign(0, address(0), 1 ether, bob);
        uint256 c = uint256(part) % 68;
        if (c == 67) {
            vm.assume(junk != s.seed);
            s.seed = junk;
        } else {
            vm.assume(junk != s.sig[c]);
            s.sig[c] = junk;
        }
        vm.expectRevert(QuantumVault.BadSignature.selector);
        _send(id, address(0), 1 ether, bob, s);
        assertEq(_nonce(id), 0);
    }

    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_chainValuesMovedForwardDoNotVerify(uint8 part, uint8 steps) public {
        // pushing a signature part further along its chain (all an attacker can do without inverting the hash) breaks it
        _openEth(1 ether);
        Signed memory s = _sign(0, address(0), 1 ether, bob);
        uint256 c = uint256(part) % 67;
        uint256 d = Wots.digits(_digest(vault, id, 0, address(0), 1 ether, bob, s.next))[c];
        vm.assume(d < 15);
        uint256 n = 1 + (uint256(steps) % (15 - d));
        s.sig[c] = Wots.chain(s.seed, c, d, d + n, s.sig[c]);
        vm.expectRevert(QuantumVault.BadSignature.selector);
        _send(id, address(0), 1 ether, bob, s);
    }

    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_tamperedFieldsRevert(uint8 which, uint256 amount2, address to2, address token2, bytes32 next2) public {
        _openUsdg(1_000e6);
        _openEth(1 ether);
        Signed memory s = _sign(0, address(usdg), 100e6, bob);
        address token = address(usdg);
        uint256 amount = 100e6;
        address to = bob;
        uint256 w = which % 4;
        if (w == 0) { vm.assume(amount2 != amount); amount = amount2; }
        if (w == 1) { vm.assume(to2 != to && to2 != address(0)); to = to2; }
        if (w == 2) { vm.assume(token2 != token); token = token2; }
        if (w == 3) { vm.assume(next2 != s.next && next2 != bytes32(0) && next2 != _key(id)); s.next = next2; }
        vm.expectRevert(QuantumVault.BadSignature.selector);
        _send(id, token, amount, to, s);
        assertEq(usdg.balanceOf(bob), 0);
        assertEq(_nonce(id), 0);
    }

    /// forge-config: default.fuzz.runs = 500
    function testFuzz_replayAcrossVaults(bytes32 otherSalt, bytes32 otherSecret) public {
        vm.assume(otherSalt != salt);
        _openEth(5 ether);
        // vault B: the same first key under another salt; vault C: other words altogether
        bytes32 first = Wots.key(vk, 0).keyHash;
        bytes32 idB = vault.vaultIdOf(first, otherSalt);
        bytes32 vkC = Wots.vaultKey(otherSecret, block.chainid, address(vault), 0);
        vm.assume(vkC != vk);
        bytes32 idC = vault.vaultIdOf(Wots.key(vkC, 0).keyHash, Wots.salt(vkC));
        vm.startPrank(alice);
        vault.openAndDeposit{value: 5 ether}(first, otherSalt, address(0), 5 ether);
        vault.openAndDeposit{value: 5 ether}(Wots.key(vkC, 0).keyHash, Wots.salt(vkC), address(0), 5 ether);
        vm.stopPrank();
        Signed memory s = _sign(0, address(0), 5 ether, bob); // for vault A
        vm.expectRevert(QuantumVault.BadSignature.selector);
        _send(idB, address(0), 5 ether, bob, s);
        vm.expectRevert(QuantumVault.BadSignature.selector);
        _send(idC, address(0), 5 ether, bob, s);
        assertTrue(_send(id, address(0), 5 ether, bob, s));
        assertEq(vault.balanceOf(idB, address(0)), 5 ether);
        assertEq(vault.balanceOf(idC, address(0)), 5 ether);
    }

    function test_replayOnAnotherChainFails() public {
        _openEth(1 ether);
        Signed memory s = _sign(0, address(0), 1 ether, bob); // signed for chain 4663
        vm.chainId(1);
        vm.expectRevert(QuantumVault.BadSignature.selector);
        _send(id, address(0), 1 ether, bob, s);
        vm.chainId(4663);
        assertTrue(_send(id, address(0), 1 ether, bob, s));
    }

    function test_replayOnAnotherDeploymentFails() public {
        QuantumVault other = new QuantumVault(address(this));
        other.setCap(address(0), 1_000 ether);
        _openEth(1 ether);
        // the same keys (a careless client) opened on a second contract
        bytes32 first = Wots.key(vk, 0).keyHash;
        vm.prank(alice);
        (bytes32 idOther,) = other.openAndDeposit{value: 1 ether}(first, salt, address(0), 1 ether);
        assertTrue(idOther != id);
        Signed memory s = _sign(0, address(0), 1 ether, bob);
        vm.prank(relayer);
        vm.expectRevert(QuantumVault.BadSignature.selector);
        other.withdraw(idOther, address(0), 1 ether, bob, s.next, s.seed, s.sig);
        // the words-derived keys differ per deployment anyway
        assertTrue(Wots.vaultKey(SECRET, block.chainid, address(other), 0) != vk);
    }

    // ------------------------------------------------------------ payouts that do not go through

    function test_receiverRejectingEthKeepsFundsAndUsesKey() public {
        _openEth(2 ether);
        address rej = address(new EthRejecter());
        vm.expectEmit(true, true, true, true);
        emit QuantumVault.WithdrawFailed(id, 0, address(0), rej, 1 ether);
        assertFalse(_send(id, address(0), 1 ether, rej, _sign(0, address(0), 1 ether, rej)));
        assertEq(vault.balanceOf(id, address(0)), 2 ether);
        assertEq(vault.totalHeld(address(0)), 2 ether);
        assertEq(_nonce(id), 1); // the key is used up: the signature can never be replayed for something else
        assertTrue(_send(id, address(0), 2 ether, bob, _sign(1, address(0), 2 ether, bob)));
        assertEq(bob.balance, 2 ether);
    }

    function test_tokenRefusingPayoutKeepsFunds() public {
        RefusingToken t = new RefusingToken();
        vault.setCap(address(t), type(uint248).max);
        t.mint(alice, 100e18);
        vm.startPrank(alice);
        t.approve(address(vault), type(uint256).max);
        vault.openAndDeposit(Wots.key(vk, 0).keyHash, salt, address(t), 100e18);
        vm.stopPrank();
        for (uint256 m = 1; m <= 3; m++) {
            t.setMode(m); // false, revert, burn all gas
            uint256 n = _nonce(id);
            assertFalse(_send(id, address(t), 10e18, bob, _sign(n, address(t), 10e18, bob)));
            assertEq(vault.balanceOf(id, address(t)), 100e18);
            assertEq(_nonce(id), n + 1);
        }
        t.setMode(0);
        assertTrue(_send(id, address(t), 10e18, bob, _sign(3, address(t), 10e18, bob)));
        assertEq(t.balanceOf(bob), 10e18);
    }

    function test_amountAboveBalanceKeepsKeyUsed() public {
        _openEth(1 ether);
        assertFalse(_send(id, address(0), 2 ether, bob, _sign(0, address(0), 2 ether, bob)));
        assertEq(vault.balanceOf(id, address(0)), 1 ether);
        assertEq(_nonce(id), 1);
    }

    function test_tooLittleGasRevertsEverything() public {
        _openEth(1 ether);
        Signed memory s = _sign(0, address(0), 1 ether, bob);
        bytes memory data = abi.encodeCall(QuantumVault.withdraw, (id, address(0), 1 ether, bob, s.next, s.seed, s.sig));
        (bool ok,) = address(vault).call{gas: 150_000}(data);
        assertFalse(ok);
        assertEq(_nonce(id), 0); // nothing happened: the same signed call can be sent again with more gas
        (ok,) = address(vault).call{gas: 400_000}(data);
        assertTrue(ok);
        assertEq(bob.balance, 1 ether);
    }

    /// whatever gas limit a sender picks, a call that does not revert has paid out (a gas estimate can never turn a
    /// payout into a failed one that still uses the key)
    /// forge-config: default.fuzz.runs = 400
    function testFuzz_anyGasThatSucceedsPays(uint256 g, bool token) public {
        _openEth(1 ether);
        _openUsdg(1_000e6);
        address t = token ? address(usdg) : address(0);
        uint256 amount = token ? 10e6 : 0.1 ether;
        address to = address(uint160(uint256(keccak256(abi.encode(g))))); // a fresh account: the dearest ETH send
        g = bound(g, 60_000, 400_000);
        Signed memory s = _sign(0, t, amount, to);
        (bool ok,) = address(vault).call{gas: g}(abi.encodeCall(QuantumVault.withdraw, (id, t, amount, to, s.next, s.seed, s.sig)));
        uint256 got = token ? usdg.balanceOf(to) : to.balance;
        if (ok) assertEq(got, amount);
        else { assertEq(got, 0); assertEq(_nonce(id), 0); }
    }

    // ------------------------------------------------------------ reentrancy

    function test_reentrantTokenIsBlockedOnPayout() public {
        ReentrantToken t = new ReentrantToken();
        vault.setCap(address(t), type(uint248).max);
        t.mint(alice, 10e18);
        vm.startPrank(alice);
        t.approve(address(vault), type(uint256).max);
        vault.openAndDeposit(Wots.key(vk, 0).keyHash, salt, address(t), 10e18);
        vm.stopPrank();
        t.arm(vault, id, "", true, false);
        assertTrue(_send(id, address(t), 4e18, bob, _sign(0, address(t), 4e18, bob)));
        assertEq(t.seen(), QuantumVault.Reentrancy.selector);
        assertEq(t.balanceOf(bob), 4e18);
        assertEq(vault.balanceOf(id, address(t)), 6e18);
        assertEq(_nonce(id), 1);
    }

    function test_reentrantTokenIsBlockedOnDeposit() public {
        ReentrantToken t = new ReentrantToken();
        vault.setCap(address(t), type(uint248).max);
        t.mint(alice, 10e18);
        _openEth(1 ether);
        // a valid signature for key 0, tried from inside a deposit
        Signed memory s = _sign(0, address(0), 1 ether, address(t));
        t.arm(vault, id, abi.encodeCall(QuantumVault.withdraw, (id, address(0), 1 ether, address(t), s.next, s.seed, s.sig)), false, true);
        vm.startPrank(alice);
        t.approve(address(vault), type(uint256).max);
        vault.deposit(id, address(t), 10e18);
        vm.stopPrank();
        assertEq(t.seen(), QuantumVault.Reentrancy.selector);
        assertEq(vault.balanceOf(id, address(0)), 1 ether);
        assertEq(_nonce(id), 0);
        assertEq(vault.balanceOf(id, address(t)), 10e18);
    }

    function test_reentrantEthReceiverIsBlocked() public {
        _openEth(2 ether);
        EthReenterer r = new EthReenterer();
        r.arm(vault, id);
        assertTrue(_send(id, address(0), 1 ether, address(r), _sign(0, address(0), 1 ether, address(r))));
        assertEq(r.seen(), QuantumVault.Reentrancy.selector);
        assertEq(address(r).balance, 1 ether);
        assertEq(vault.balanceOf(id, address(0)), 1 ether);
    }

    // ------------------------------------------------------------ admin: deposits only

    function test_pauseStopsDepositsNeverWithdrawals() public {
        _openUsdg(1_000e6);
        vault.setDepositsPaused(true);
        vm.prank(alice);
        vm.expectRevert(QuantumVault.DepositsPaused.selector);
        vault.deposit(id, address(usdg), 1e6);
        vault.setCap(address(usdg), 0); // and the cap below what is held
        assertTrue(_send(id, address(usdg), 600e6, bob, _sign(0, address(usdg), 600e6, bob)));
        assertEq(usdg.balanceOf(bob), 600e6);
        vault.setDepositsPaused(false);
        vm.prank(alice);
        vm.expectRevert(QuantumVault.CapReached.selector);
        vault.deposit(id, address(usdg), 1e6);
    }

    function test_capsCountWhatIsHeld() public {
        vault.setCap(address(usdg), 1_000e6);
        _openUsdg(600e6);
        vm.startPrank(alice);
        vault.deposit(id, address(usdg), 400e6);
        vm.expectRevert(QuantumVault.CapReached.selector);
        vault.deposit(id, address(usdg), 1);
        vm.stopPrank();
        assertTrue(_send(id, address(usdg), 100e6, bob, _sign(0, address(usdg), 100e6, bob)));
        vm.prank(alice);
        vault.deposit(id, address(usdg), 100e6);
        assertEq(vault.totalHeld(address(usdg)), 1_000e6);
    }

    function test_defaultCapForOtherTokens() public {
        VaultToken other = new VaultToken(18, 0);
        other.mint(alice, 10e18);
        vm.prank(alice);
        other.approve(address(vault), type(uint256).max);
        _openEth(1 ether);
        assertEq(vault.capOf(address(other)), 0);
        vm.prank(alice);
        vm.expectRevert(QuantumVault.CapReached.selector);
        vault.deposit(id, address(other), 1e18);
        vault.setDefaultCap(5e18);
        vm.prank(alice);
        vault.deposit(id, address(other), 5e18);
        vault.setCap(address(other), 6e18);
        assertEq(vault.capOf(address(other)), 6e18);
        vault.clearCap(address(other));
        assertEq(vault.capOf(address(other)), 5e18);
    }

    function test_adminFunctionsAreAdminOnly() public {
        vm.startPrank(alice);
        vm.expectRevert(QuantumVault.NotAdmin.selector);
        vault.setDepositsPaused(true);
        vm.expectRevert(QuantumVault.NotAdmin.selector);
        vault.setCap(address(usdg), 1);
        vm.expectRevert(QuantumVault.NotAdmin.selector);
        vault.clearCap(address(usdg));
        vm.expectRevert(QuantumVault.NotAdmin.selector);
        vault.setDefaultCap(1);
        vm.expectRevert(QuantumVault.NotAdmin.selector);
        vault.transferAdmin(alice);
        vm.expectRevert(QuantumVault.NotAdmin.selector);
        vault.renounceAdmin();
        vm.stopPrank();
    }

    function test_twoStepAdminAndRenounce() public {
        vault.transferAdmin(bob);
        assertEq(vault.admin(), address(this));
        vm.prank(alice);
        vm.expectRevert(QuantumVault.NotAdmin.selector);
        vault.acceptAdmin();
        vm.prank(bob);
        vault.acceptAdmin();
        assertEq(vault.admin(), bob);
        vm.prank(bob);
        vault.setDepositsPaused(true);
        vm.prank(bob);
        vault.renounceAdmin();
        assertEq(vault.admin(), address(0));
        vm.prank(bob);
        vm.expectRevert(QuantumVault.NotAdmin.selector);
        vault.setDepositsPaused(false);
    }

    // ------------------------------------------------------------ accounting

    /// whatever is deposited into two vaults and taken out of one, the books match the tokens held
    /// forge-config: default.fuzz.runs = 1000
    function testFuzz_solvent(uint96 a, uint96 b, uint96 w) public {
        uint256 da = bound(a, 1, 4_000e6);
        uint256 db = bound(b, 1, 4_000e6);
        uint256 out = bound(w, 0, da + 1); // one more than held: the payout fails, the books stay the same
        _openUsdg(da);
        bytes32 vk2 = Wots.vaultKey(SECRET, block.chainid, address(vault), 1);
        vm.prank(alice);
        (bytes32 id2,) = vault.openAndDeposit(Wots.key(vk2, 0).keyHash, Wots.salt(vk2), address(usdg), db);
        bool paid = _send(id, address(usdg), out, bob, _sign(0, address(usdg), out, bob));
        assertEq(paid, out <= da);
        uint256 left = paid ? da - out : da;
        assertEq(vault.balanceOf(id, address(usdg)), left);
        assertEq(vault.balanceOf(id2, address(usdg)), db);
        assertEq(vault.totalHeld(address(usdg)), left + db);
        assertEq(usdg.balanceOf(address(vault)), left + db);
    }

    // ------------------------------------------------------------ the JS implementation (lib/vault.mjs)

    string constant FIXTURE = "../test/fixtures/vault-vectors.json";

    function _jb(string memory j, string memory a, uint256 i, string memory b) internal pure returns (bytes32) {
        return vm.parseJsonBytes32(j, string.concat(a, vm.toString(i), b));
    }

    function _vectorVault() internal returns (string memory j, QuantumVault v, bytes32 vkey) {
        j = vm.readFile(FIXTURE);
        vm.chainId(vm.parseJsonUint(j, ".chainId"));
        address at = vm.parseJsonAddress(j, ".contract");
        deployCodeTo("QuantumVault.sol:QuantumVault", abi.encode(address(this)), at);
        deployCodeTo("QuantumVault.t.sol:VaultToken", abi.encode(uint8(6), uint256(0)), vm.parseJsonAddress(j, ".token"));
        v = QuantumVault(payable(at));
        vkey = Wots.vaultKey(vm.parseJsonBytes32(j, ".secret"), block.chainid, at, 0);
    }

    /// the Solidity signer derives the same keys from the same secret as lib/vault.mjs
    function test_vectorsKeysFromJs() public {
        (string memory j, QuantumVault v, bytes32 vkey) = _vectorVault();
        assertEq(v.WITHDRAW_TAG(), vm.parseJsonBytes32(j, ".withdrawTag"));
        assertEq(Wots.salt(vkey), vm.parseJsonBytes32(j, ".salt"));
        for (uint256 i = 0; i < 4; i++) {
            Wots.Key memory k = Wots.key(vkey, i);
            assertEq(k.seed, _jb(j, ".keys[", i, "].seed"));
            assertEq(k.keyHash, _jb(j, ".keys[", i, "].keyHash"));
        }
        assertEq(vm.parseJsonBytes32(j, ".firstKeyHash"), Wots.key(vkey, 0).keyHash);
    }

    /// raw signatures made in JS verify in the contract and equal the Solidity signer's, the checksum at both ends
    function test_vectorsRawSignaturesFromJs() public {
        (string memory j, QuantumVault v, bytes32 vkey) = _vectorVault();
        Wots.Key memory k0 = Wots.key(vkey, 0);
        for (uint256 i = 0; i < 3; i++) {
            bytes32 digest = _jb(j, ".raw[", i, "].digest");
            bytes32[] memory sg = vm.parseJsonBytes32Array(j, string.concat(".raw[", vm.toString(i), "].sig"));
            bytes32[67] memory sig;
            for (uint256 c = 0; c < 67; c++) sig[c] = sg[c];
            assertEq(v.wotsKeyHash(digest, _jb(j, ".raw[", i, "].seed"), sig), _jb(j, ".raw[", i, "].keyHash"));
            assertEq(keccak256(abi.encode(Wots.sign(digest, k0))), keccak256(abi.encode(sig)));
        }
    }

    /// the vault, funded, then the three signed calls exactly as lib/vault.mjs encoded them
    function test_vectorsWithdrawalsFromJs() public {
        (string memory j, QuantumVault v,) = _vectorVault();
        address tok = vm.parseJsonAddress(j, ".token");
        v.setCap(address(0), 10 ether);
        v.setCap(tok, 10e6);
        VaultToken(tok).mint(alice, 2e6);
        vm.startPrank(alice);
        VaultToken(tok).approve(address(v), type(uint256).max);
        (bytes32 vid,) = v.openAndDeposit{value: 1 ether}(vm.parseJsonBytes32(j, ".firstKeyHash"), vm.parseJsonBytes32(j, ".salt"), address(0), 1 ether);
        v.deposit(vid, tok, 2e6);
        vm.stopPrank();
        assertEq(vid, vm.parseJsonBytes32(j, ".vaultId"));
        for (uint256 i = 0; i < 3; i++) {
            string memory p = string.concat(".withdrawals[", vm.toString(i), "]");
            assertEq(
                v.withdrawDigest(
                    vid,
                    vm.parseJsonAddress(j, string.concat(p, ".token")),
                    vm.parseJsonUint(j, string.concat(p, ".amount")),
                    vm.parseJsonAddress(j, string.concat(p, ".to")),
                    vm.parseJsonBytes32(j, string.concat(p, ".nextKeyHash"))
                ),
                vm.parseJsonBytes32(j, string.concat(p, ".digest"))
            );
            vm.prank(relayer);
            (bool ok, bytes memory ret) = address(v).call(vm.parseJsonBytes(j, string.concat(p, ".data")));
            assertTrue(ok);
            assertTrue(abi.decode(ret, (bool)));
        }
        address to = vm.parseJsonAddress(j, ".to");
        assertEq(to.balance, 0.25 ether);
        assertEq(VaultToken(tok).balanceOf(to), 1234567);
        (bytes32 kh, uint64 n,) = v.vaults(vid);
        assertEq(n, 3);
        assertEq(kh, vm.parseJsonBytes32(j, ".keys[3].keyHash"));
    }

    // ------------------------------------------------------------ gas

    /// gas of one call as a fresh transaction would pay it (every account and slot cold), without the 21,000 base and
    /// the calldata; refunds are not subtracted
    function _measure(bytes32 vid, address token, uint256 amount, address to, Signed memory s) internal returns (uint256) {
        vm.cool(address(vault));
        vm.cool(address(usdg));
        vm.cool(to);
        vm.prank(relayer);
        vault.withdraw(vid, token, amount, to, s.next, s.seed, s.sig);
        return _lastGas();
    }

    /// vm.lastCallGas().gasTotalUsed, read by hand: this forge-std's Gas struct has more fields than older forge answers
    function _lastGas() internal view returns (uint256 used) {
        (bool ok, bytes memory ret) = address(vm).staticcall(abi.encodeWithSignature("lastCallGas()"));
        require(ok && ret.length >= 64, "lastCallGas");
        (, used) = abi.decode(ret, (uint256, uint256));
    }

    function test_gasOneWithdrawal() public {
        _openEth(2 ether);
        _openUsdg(1_000e6);
        vm.deal(bob, 1); // a receiver that exists already, as most do
        usdg.mint(bob, 1);
        uint256 gToken = _measure(id, address(usdg), 100e6, bob, _sign(0, address(usdg), 100e6, bob));
        uint256 gEth = _measure(id, address(0), 0.1 ether, bob, _sign(1, address(0), 0.1 ether, bob));
        uint256 gRotate = _measure(id, address(0), 0, address(0), _sign(2, address(0), 0, address(0)));
        Signed memory s = _sign(3, address(0), 0, address(0));
        bytes32 d = _digest(vault, id, 3, address(0), 0, address(0), s.next);
        vault.wotsKeyHash(d, s.seed, s.sig);
        uint256 gVerify = _lastGas();
        uint256[67] memory dg = Wots.digits(d);
        uint256 steps;
        for (uint256 c = 0; c < 67; c++) steps += 15 - dg[c];
        emit log_named_uint("withdraw, USDG-like token (execution gas)", gToken);
        emit log_named_uint("withdraw, ETH (execution gas)", gEth);
        emit log_named_uint("key change only (execution gas)", gRotate);
        emit log_named_uint("signature check alone (execution gas)", gVerify);
        emit log_named_uint("  hash steps in that check (average about 510)", steps);
        emit log_named_uint("calldata bytes per withdraw call", 4 + 6 * 32 + 67 * 32);
        assertLt(gToken, 130_000);
        assertLt(gEth, 130_000);
    }
}
