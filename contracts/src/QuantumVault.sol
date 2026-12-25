// SPDX-License-Identifier: BSD-3-Clause
pragma solidity 0.8.28;

interface IERC20Bal {
    function balanceOf(address) external view returns (uint256);
}

/// @title SANCTUM Quantum Vault, Robinhood Chain
/// @notice Holds ETH and ERC-20 tokens in vaults. Funds leave a vault only with a hash-based one-time signature
/// (Winternitz W-OTS+, keccak256, w = 16) made by the vault's current one-time key. No elliptic-curve (secp256k1) key
/// can move them: not the account that deposited, not the account that sends the withdrawal, not the admin. Any
/// account may send a signed withdrawal and pay its gas; the signature fixes the vault, the key number, the token, the
/// amount, the receiver and the next key, so whoever sends it cannot change where the funds go.
///
/// Every signature names the vault's next one-time key, so each key signs once. A valid signature always uses up its
/// key, even when the payout itself does not go through (a token that refuses the transfer, a receiver that rejects
/// ETH, an amount above the balance): the funds then stay in the vault, `WithdrawFailed` is emitted, and the next key
/// is in force. A signed withdrawal therefore never stays usable for a second, different message.
///
/// @dev Admin powers, all of them: pause new deposits, and set deposit caps per token (a beta safety limit on how much
/// may sit in the contract). The admin can never block, delay or take a withdrawal: `withdraw` reads neither `admin`,
/// `depositsPaused` nor any cap, and no function moves funds without a one-time signature. There is no upgrade path,
/// no sweep, no self-destruct and no fee.
///
/// Signature scheme (frozen; lib/vault.mjs is byte-for-byte the same):
///   digest  = keccak256(abi.encode(WITHDRAW_TAG, chainid, this, vaultId, nonce, token, amount, to, nextKeyHash))
///   digits  = the 64 nibbles of digest, high nibble first, then the 3 nibbles of the checksum sum(15 - d) (max 960)
///   F(i,j,x)= keccak256(bytes32(seed with its last two bytes set to i, j) || x)      chain i, step j -> j + 1
///   pk[i]   = F applied from step digit[i] up to step 15 on sig[i]
///   keyHash = keccak256(seed || pk[0] || ... || pk[66])
contract QuantumVault {
    // ---------------------------------------------------------------- constants

    /// Winternitz parameter: 4 bits per chain, chains of 15 steps.
    uint256 public constant W = 16;
    /// 64 message chains + 3 checksum chains.
    uint256 public constant CHAINS = 67;
    bytes32 public constant WITHDRAW_TAG = keccak256("SANCTUM QuantumVault v1: withdraw");
    /// Gas handed to the token transfer or the ETH receiver. Fixed so that the outcome of a payout does not depend on
    /// the gas limit the sender chose: too little gas reverts the whole call (`LowGas`), it never turns a payout into a
    /// failed one that still uses up the key.
    uint256 public constant TRANSFER_GAS = 100_000;
    uint256 private constant _AFTER_CALL = 60_000; // cold access, value transfer, new account, restore + event

    // ---------------------------------------------------------------- state

    struct Vault {
        bytes32 keyHash; // hash of the current one-time public key
        uint64 nonce; //    number of signatures made so far = index of the current key
        bool exists;
    }

    struct Cap {
        bool set;
        uint248 amount;
    }

    mapping(bytes32 => Vault) public vaults;
    /// vault id => token (address(0) = ETH) => amount held for that vault
    mapping(bytes32 => mapping(address => uint256)) public balanceOf;
    /// token => amount held for all vaults together
    mapping(address => uint256) public totalHeld;

    address public admin;
    address public pendingAdmin;
    bool public depositsPaused;
    /// cap for tokens without one of their own (0 = only tokens with a cap of their own can be deposited)
    uint256 public defaultCap;
    mapping(address => Cap) private _caps;

    bool private transient _entered;

    // ---------------------------------------------------------------- events and errors

    event Opened(bytes32 indexed vaultId, bytes32 firstKeyHash, bytes32 salt);
    event Deposited(bytes32 indexed vaultId, address indexed token, address indexed from, uint256 amount);
    event KeyUsed(bytes32 indexed vaultId, uint64 indexed nonce, bytes32 nextKeyHash);
    event Withdrawn(bytes32 indexed vaultId, uint64 indexed nonce, address indexed token, address to, uint256 amount);
    event WithdrawFailed(bytes32 indexed vaultId, uint64 indexed nonce, address indexed token, address to, uint256 amount);
    event DepositsPausedSet(bool paused);
    event CapSet(address indexed token, bool set, uint256 cap);
    event DefaultCapSet(uint256 cap);
    event AdminTransferStarted(address indexed from, address indexed to);
    event AdminTransferred(address indexed from, address indexed to);

    error NotAdmin();
    error Reentrancy();
    error NoVault();
    error ZeroKey();
    error BadNextKey();
    error BadAmount();
    error BadSignature();
    error DepositsPaused();
    error CapReached();
    error TransferFailed();
    error ZeroAddress();
    error LowGas();

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier nonReentrant() {
        if (_entered) revert Reentrancy();
        _entered = true;
        _;
        _entered = false;
    }

    constructor(address admin_) {
        admin = admin_;
        emit AdminTransferred(address(0), admin_);
    }

    /// Plain ETH without a vault id would belong to nobody.
    receive() external payable {
        revert BadAmount();
    }

    // ---------------------------------------------------------------- vaults

    function vaultIdOf(bytes32 firstKeyHash, bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), firstKeyHash, salt));
    }

    /// @notice Register a vault whose first one-time key hashes to `firstKeyHash`. Anyone may call it; opening an
    /// existing vault changes nothing (its key may have moved on since).
    function open(bytes32 firstKeyHash, bytes32 salt) external returns (bytes32 vaultId) {
        return _open(firstKeyHash, salt);
    }

    /// @notice Add `amount` of `token` (address(0) = ETH, sent as msg.value) to an existing vault. Anyone may deposit.
    /// The vault is credited with what actually arrived, so tokens that take a fee on transfer are credited correctly.
    /// A deposit cannot be taken back by its sender: only the vault's one-time key moves it.
    function deposit(bytes32 vaultId, address token, uint256 amount) external payable nonReentrant returns (uint256 credited) {
        if (!vaults[vaultId].exists) revert NoVault();
        return _deposit(vaultId, token, amount);
    }

    /// @notice Open the vault if it is new, then deposit into it.
    function openAndDeposit(bytes32 firstKeyHash, bytes32 salt, address token, uint256 amount)
        external
        payable
        nonReentrant
        returns (bytes32 vaultId, uint256 credited)
    {
        vaultId = _open(firstKeyHash, salt);
        credited = _deposit(vaultId, token, amount);
    }

    /// @notice Move `amount` of `token` out of the vault to `to`, signed by the vault's current one-time key, and make
    /// `nextKeyHash` the vault's key. `amount` 0 only changes the key (`token` and `to` are then free). Any account may
    /// send it. Returns false when the signature was valid but the payout did not go through: the key is used up all the
    /// same and the funds stay in the vault.
    /// @dev Callable while deposits are paused, whatever the caps say; the admin has no say over it.
    function withdraw(
        bytes32 vaultId,
        address token,
        uint256 amount,
        address to,
        bytes32 nextKeyHash,
        bytes32 seed,
        bytes32[67] calldata sig
    ) external nonReentrant returns (bool paid) {
        Vault storage v = vaults[vaultId];
        if (!v.exists) revert NoVault();
        bytes32 keyHash = v.keyHash;
        if (nextKeyHash == bytes32(0) || nextKeyHash == keyHash) revert BadNextKey();
        if (amount != 0 && to == address(0)) revert ZeroAddress();
        uint64 nonce = v.nonce;
        if (wotsKeyHash(_digest(vaultId, nonce, token, amount, to, nextKeyHash), seed, sig) != keyHash) revert BadSignature();

        // the key is spent from here on, whatever happens to the payout
        v.keyHash = nextKeyHash;
        v.nonce = nonce + 1;
        emit KeyUsed(vaultId, nonce, nextKeyHash);
        if (amount == 0) return true;

        uint256 bal = balanceOf[vaultId][token];
        if (bal < amount) {
            emit WithdrawFailed(vaultId, nonce, token, to, amount);
            return false;
        }
        balanceOf[vaultId][token] = bal - amount;
        totalHeld[token] -= amount;
        if (gasleft() < TRANSFER_GAS + TRANSFER_GAS / 63 + _AFTER_CALL) revert LowGas();
        paid = token == address(0) ? _sendEth(to, amount) : _sendToken(token, to, amount);
        if (paid) {
            emit Withdrawn(vaultId, nonce, token, to, amount);
        } else {
            balanceOf[vaultId][token] = bal;
            totalHeld[token] += amount;
            emit WithdrawFailed(vaultId, nonce, token, to, amount);
        }
    }

    // ---------------------------------------------------------------- views

    /// @notice What the vault's current key must sign for this withdrawal.
    function withdrawDigest(bytes32 vaultId, address token, uint256 amount, address to, bytes32 nextKeyHash)
        external
        view
        returns (bytes32)
    {
        return _digest(vaultId, vaults[vaultId].nonce, token, amount, to, nextKeyHash);
    }

    function capOf(address token) public view returns (uint256) {
        Cap memory c = _caps[token];
        return c.set ? c.amount : defaultCap;
    }

    /// @notice The one-time public key hash that `sig` and `seed` sign `digest` with. A signature is valid for a key
    /// exactly when this equals the key's hash.
    function wotsKeyHash(bytes32 digest, bytes32 seed, bytes32[67] calldata sig) public pure returns (bytes32 h) {
        assembly ("memory-safe") {
            let ptr := mload(0x40) // scratch above the free memory pointer: seed, then the 67 chain ends
            mstore(ptr, seed)
            let base := and(seed, not(0xffff))
            let csum := 0
            for { let i := 0 } lt(i, 67) { i := add(i, 1) } {
                let d
                switch lt(i, 64)
                case 1 {
                    d := and(shr(sub(252, shl(2, i)), digest), 0xf)
                    csum := add(csum, sub(15, d))
                }
                default { d := and(shr(sub(8, shl(2, sub(i, 64))), csum), 0xf) }
                // scratch: word 0 = seed with byte 30 = chain, byte 31 = step; word 1 = the chain value
                mstore(0x00, or(base, shl(8, i)))
                mstore(0x20, calldataload(add(sig, shl(5, i))))
                let j := d
                for {} lt(j, 13) { j := add(j, 3) } {
                    mstore8(0x1f, j)
                    mstore(0x20, keccak256(0x00, 0x40))
                    mstore8(0x1f, add(j, 1))
                    mstore(0x20, keccak256(0x00, 0x40))
                    mstore8(0x1f, add(j, 2))
                    mstore(0x20, keccak256(0x00, 0x40))
                }
                // j is 13, 14 or 15 here: up to two steps left
                if lt(j, 15) {
                    mstore8(0x1f, j)
                    mstore(0x20, keccak256(0x00, 0x40))
                    if lt(j, 14) {
                        mstore8(0x1f, 14)
                        mstore(0x20, keccak256(0x00, 0x40))
                    }
                }
                mstore(add(ptr, shl(5, add(i, 1))), mload(0x20))
            }
            h := keccak256(ptr, 2176) // 68 words
        }
    }

    // ---------------------------------------------------------------- admin (deposits only)

    /// @notice Stop or allow new deposits. Withdrawals are not affected.
    function setDepositsPaused(bool paused) external onlyAdmin {
        depositsPaused = paused;
        emit DepositsPausedSet(paused);
    }

    /// @notice Most of `token` that may sit in the contract for all vaults together. Lowering it below what is held
    /// stops new deposits of that token; withdrawals are not affected.
    function setCap(address token, uint248 cap) external onlyAdmin {
        _caps[token] = Cap(true, cap);
        emit CapSet(token, true, cap);
    }

    /// @notice Let `token` fall back to the default cap.
    function clearCap(address token) external onlyAdmin {
        delete _caps[token];
        emit CapSet(token, false, defaultCap);
    }

    function setDefaultCap(uint256 cap) external onlyAdmin {
        defaultCap = cap;
        emit DefaultCapSet(cap);
    }

    function transferAdmin(address to) external onlyAdmin {
        pendingAdmin = to;
        emit AdminTransferStarted(admin, to);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin) revert NotAdmin();
        emit AdminTransferred(admin, msg.sender);
        admin = msg.sender;
        pendingAdmin = address(0);
    }

    /// @notice Give up the admin role for good: pause and caps stay as they are, forever.
    function renounceAdmin() external onlyAdmin {
        emit AdminTransferred(admin, address(0));
        admin = address(0);
        pendingAdmin = address(0);
    }

    // ---------------------------------------------------------------- internal

    function _open(bytes32 firstKeyHash, bytes32 salt) private returns (bytes32 vaultId) {
        if (firstKeyHash == bytes32(0)) revert ZeroKey();
        vaultId = vaultIdOf(firstKeyHash, salt);
        Vault storage v = vaults[vaultId];
        if (!v.exists) {
            v.keyHash = firstKeyHash;
            v.exists = true;
            emit Opened(vaultId, firstKeyHash, salt);
        }
    }

    function _deposit(bytes32 vaultId, address token, uint256 amount) private returns (uint256 got) {
        if (depositsPaused) revert DepositsPaused();
        if (amount == 0) revert BadAmount();
        if (token == address(0)) {
            if (msg.value != amount) revert BadAmount();
            got = amount;
        } else {
            if (msg.value != 0) revert BadAmount();
            uint256 before = IERC20Bal(token).balanceOf(address(this));
            (bool ok, bytes memory ret) =
                token.call(abi.encodeWithSelector(0x23b872dd, msg.sender, address(this), amount)); // transferFrom
            if (!ok || (ret.length != 0 && (ret.length < 32 || abi.decode(ret, (uint256)) != 1))) revert TransferFailed();
            got = IERC20Bal(token).balanceOf(address(this)) - before;
            if (got == 0) revert BadAmount();
        }
        uint256 held = totalHeld[token] + got;
        if (held > capOf(token)) revert CapReached();
        totalHeld[token] = held;
        balanceOf[vaultId][token] += got;
        emit Deposited(vaultId, token, msg.sender, got);
    }

    function _digest(bytes32 vaultId, uint64 nonce, address token, uint256 amount, address to, bytes32 nextKeyHash)
        private
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(WITHDRAW_TAG, block.chainid, address(this), vaultId, uint256(nonce), token, amount, to, nextKeyHash));
    }

    /// ETH to `to` with a fixed gas allowance; the receiver's answer is not copied.
    function _sendEth(address to, uint256 amount) private returns (bool ok) {
        assembly ("memory-safe") {
            ok := call(TRANSFER_GAS, to, amount, 0, 0, 0, 0)
        }
    }

    /// ERC-20 transfer that accepts tokens returning nothing or true, and treats false, a revert or a token without
    /// code as a failed payout. At most one word of the answer is read.
    function _sendToken(address token, address to, uint256 amount) private returns (bool ok) {
        if (token.code.length == 0) return false;
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, shl(224, 0xa9059cbb)) // transfer(address,uint256)
            mstore(add(ptr, 4), to)
            mstore(add(ptr, 36), amount)
            ok := call(TRANSFER_GAS, token, 0, ptr, 68, 0, 32)
            if ok {
                if returndatasize() { ok := and(gt(returndatasize(), 31), eq(mload(0), 1)) }
            }
        }
    }
}
