# ACL and Allow Patterns — the #1 source of fhEVM bugs

The Zama FHE coprocessor enforces a per-ciphertext access control list. Every encrypted value (`euint*`, `ebool`, `eaddress`) is bound to a set of addresses authorized to operate on it or decrypt it. If a contract or user without ACL tries to read a ciphertext, the operation reverts at decryption time.

Bugs in this layer manifest **far from where they're introduced**: a missing `FHE.allowThis` in function A causes function B to revert two transactions later. Half the debug time on fhEVM contracts is spent tracing back to the missing ACL grant.

This file is the reference for getting it right the first time.

## The Four ACL Primitives

```solidity
import {FHE} from "@fhevm/solidity/lib/FHE.sol";

FHE.allowThis(value)              // Grant the contract itself permission to operate on `value` in future tx
FHE.allow(value, address)         // Grant `address` permission to operate / user-decrypt `value`
FHE.allowTransient(value, address) // Grant for the current tx only — auto-revoked on tx end
FHE.makePubliclyDecryptable(value) // Anyone can decrypt via gateway. ONE-WAY — cannot revoke.
```

Plus, every encrypted value has an implicit "creator" ACL — the contract that called `FHE.fromExternal()` or `FHE.asEuint*()` automatically gets ACL on that handle for the duration of that transaction. If you want it to persist, you must call `allowThis` before the function returns.

## Rule 1: `allowThis` on every storage write

Every time you assign an encrypted value to a contract storage location, the next transaction that reads it cannot operate on it unless the contract has explicit ACL.

```solidity
// WRONG — next tx that reads `bestBid` will revert
function placeBid(externalEuint64 enc, bytes calldata proof) external {
    euint64 price = FHE.fromExternal(enc, proof);
    bestBid = FHE.gt(price, bestBid) ? price : bestBid;  // hypothetical syntax for clarity
}

// RIGHT
function placeBid(externalEuint64 enc, bytes calldata proof) external {
    euint64 price = FHE.fromExternal(enc, proof);
    ebool higher = FHE.gt(price, bestBid);
    bestBid = FHE.select(higher, price, bestBid);
    FHE.allowThis(bestBid);  // CRITICAL — without this, next tx cannot read bestBid
}
```

Memory locals get implicit ACL during the same tx, but the moment a value crosses a storage write OR the function returns, you need explicit `allowThis`.

## Rule 2: `allow(value, user)` for everything the user must decrypt

A user calling `userDecrypt*` via the SDK can only decrypt ciphertexts they have ACL on. Grant it in the same tx that produced the value.

```solidity
function getMyEncryptedBalance() external returns (euint64) {
    euint64 balance = balances[msg.sender];
    FHE.allowThis(balance);              // contract retains ACL
    FHE.allow(balance, msg.sender);      // sender can now decrypt
    return balance;
}
```

If you forget `FHE.allow(value, user)`, the user's SDK call to `userDecryptEuint64` will fail with a non-obvious "ACL denied" error.

## Rule 3: `allowTransient` for one-shot inter-contract calls

When contract A calls contract B with an encrypted value as an argument, B needs ACL during its execution. Use `allowTransient` — the grant auto-revokes when the tx ends, preventing accidental persistence.

```solidity
// Contract A calling B
function settle(uint256 id, euint64 amount) external {
    FHE.allowTransient(amount, address(tokenContract));
    tokenContract.confidentialTransferFrom(msg.sender, address(this), amount);
    // After this tx, tokenContract no longer has ACL — clean isolation
}
```

If you used `FHE.allow` instead, B retains ACL forever — usually not what you want for a one-shot call.

## Rule 4: `makePubliclyDecryptable` only on FINAL settlement values

Once a value is publicly decryptable, anyone via the gateway can decrypt it. **This is irreversible.** Use it only for values that are MEANT to be public after the relevant event:

- Auction clearing price (after settlement)
- Winner index flags (after resolve)
- Public DAO tally (after vote close)

```solidity
function settle(uint256 auctionId, uint64 claimedSecondPrice) external {
    // Verify the claim against encrypted state
    ebool priceMatches = FHE.eq(FHE.asEuint64(claimedSecondPrice), settlementPrice);
    FHE.allowThis(priceMatches);
    FHE.makePubliclyDecryptable(priceMatches);  // anyone can audit the verification

    require(claimedSecondPrice >= reservePrice, "below reserve");
    // ... transfer logic with plaintext claimedSecondPrice
}
```

NEVER call `makePubliclyDecryptable` on intermediate values, individual votes, individual bids, or anything you might want sealed later. There is no `unmakePubliclyDecryptable`.

## Rule 5: External calls that consume ciphertext need ACL

When passing a handle to another contract's function, that contract needs ACL on the handle to use it. Grant via `allow` or `allowTransient` before the call.

```solidity
// In SealedAuction (calling ERC-7984 token)
function _takeDeposit(IERC7984 bidToken, address from, uint64 amount) internal {
    euint64 encAmount = FHE.asEuint64(amount);
    FHE.allowThis(encAmount);
    FHE.allow(encAmount, address(bidToken));  // token needs ACL to use the handle
    bidToken.confidentialTransferFrom(from, address(this), encAmount);
}
```

Without the `FHE.allow(encAmount, address(bidToken))`, the token contract's internal ops on `encAmount` will fail.

## Rule 6: Re-allow after every storage round-trip

Reading an encrypted value from storage in tx N+1 does not preserve ACL from tx N. If the value already has `allowThis` from when it was written, the contract can read and operate. But if you compute a NEW value derived from it and persist that, the new value needs its own `allowThis`.

```solidity
function increment(uint256 id) external {
    euint64 current = counter[id];           // contract has ACL from prior allowThis
    euint64 next = FHE.add(current, FHE.asEuint64(1));
    counter[id] = next;
    FHE.allowThis(next);                     // CRITICAL — next read needs ACL
}
```

## Rule 7: The fhEVM mock is forgiving; live fhEVM is not

The Hardhat fhEVM mock plugin sometimes auto-grants ACL where the live coprocessor does not. **Tests can pass on mock and revert on Sepolia.** Two defenses:

1. Always write `FHE.allowThis` and `FHE.allow` explicitly. Treat them as required, not optional.
2. After significant FHE work, deploy to Sepolia and run an integration smoke test before handing off.

## ACL Decision Tree

When you compute a new encrypted value, ask in order:

1. Will the contract read it again in a future tx? → `FHE.allowThis(value)`
2. Will a user need to decrypt it via SDK? → `FHE.allow(value, user)`
3. Will another contract operate on it in the same tx? → `FHE.allowTransient(value, otherContract)`
4. Will another contract operate on it across multiple txs? → `FHE.allow(value, otherContract)`
5. Should anyone be able to read it after a known event? → `FHE.makePubliclyDecryptable(value)` (irreversible — only on final settlement values)

If the answer is yes to any, add the call BEFORE the function returns. Default to "yes" on (1) for any value you persist in storage.
