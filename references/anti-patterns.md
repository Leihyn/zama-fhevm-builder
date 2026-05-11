# fhEVM Anti-Patterns — fifteen footguns that bite

Read this last. Each entry is a real bug class that surfaces in production fhEVM contracts. The fix follows the wrong example. The "Why it bites" line explains the failure mode so you can recognize variants.

---

## 1. Branching on plaintext after FHE comparison

```solidity
// WRONG — defeats the entire privacy model
ebool isHigher = FHE.gt(price, bestPrice);
bool plain = decrypt(isHigher);  // requires async oracle anyway
if (plain) { bestPrice = price; }
```

```solidity
// RIGHT — conditional select stays on ciphertext
ebool isHigher = FHE.gt(price, bestPrice);
bestPrice = FHE.select(isHigher, price, bestPrice);
FHE.allowThis(bestPrice);
```

**Why it bites:** decryption is async (oracle callback) and reveals the plaintext to anyone watching the gateway. The whole point of FHE is to NEVER decrypt secrets — `FHE.select` is how you do conditional logic without revealing the condition.

---

## 2. Missing `FHE.allowThis` on storage writes

```solidity
// WRONG — next tx that reads counter[id] will revert
counter[id] = FHE.add(counter[id], FHE.asEuint64(1));
```

```solidity
// RIGHT
euint64 next = FHE.add(counter[id], FHE.asEuint64(1));
counter[id] = next;
FHE.allowThis(next);
```

**Why it bites:** ACL is per-handle, not per-storage-slot. A new handle from `FHE.add` has no ACL until you grant it. The bug manifests in the NEXT transaction, not the current one — debug-far from the cause.

---

## 3. Chained `FHE.select` gas blowup

```solidity
// WRONG — N-way conditional becomes N FHE.select calls + N-1 FHE.eq
function findIndex(euint64 needle, euint64[] storage haystack) {
    euint64 result = FHE.asEuint64(type(uint64).max);
    for (uint i = 0; i < haystack.length; i++) {
        ebool match = FHE.eq(haystack[i], needle);
        result = FHE.select(match, FHE.asEuint64(uint64(i)), result);  // each iter: ~150k gas
    }
    return result;
}
```

**Why it bites:** linear scan over N encrypted values is `N * (FHE.eq + FHE.select)` ≈ `N * 100k–150k` gas on live fhEVM. At N=100, that's 15M gas — past block limit. Either split into multi-pass (`SealedAuction.resolvePass1` / `resolvePass2`), or rethink whether you need to do the comparison in encrypted space at all.

---

## 4. Re-converting plaintext constants in loops

```solidity
// WRONG — FHE.asEuint64(0) is recomputed N times
for (uint i = 0; i < n; i++) {
    bids[i] = FHE.select(matched[i], FHE.asEuint64(0), bids[i]);
}
```

```solidity
// RIGHT — compute the constant once
euint64 zero = FHE.asEuint64(0);
FHE.allowThis(zero);
for (uint i = 0; i < n; i++) {
    bids[i] = FHE.select(matched[i], zero, bids[i]);
    FHE.allowThis(bids[i]);
}
```

**Why it bites:** `FHE.asEuint*` of a plaintext constant is ~5k gas per call. In a tight loop this dominates the cost. Cache outside the loop.

---

## 5. ERC-20 `allowance` leaks balance information

```solidity
// WRONG — using ERC-20 approve/transferFrom for confidential payments
encryptedToken.approve(spender, encAmount);  // doesn't even compile typically
```

```solidity
// RIGHT — ERC-7984 operator pattern
encryptedToken.setOperator(spender, deadline);
spender.confidentialTransferFrom(holder, recipient, encAmount);
```

**Why it bites:** the ERC-20 `allowance(holder, spender)` getter is public. With encrypted balances and partial allowance consumption, gas patterns and remaining allowance leak the original encrypted amount. ERC-7984 deliberately uses a binary operator approval (yes/no for a deadline) to close this side channel.

---

## 6. Calling another contract without granting it ACL

```solidity
// WRONG — token contract has no ACL on encAmount, internal ops fail
function deposit(uint64 amount) external {
    euint64 encAmount = FHE.asEuint64(amount);
    FHE.allowThis(encAmount);
    token.confidentialTransferFrom(msg.sender, address(this), encAmount);  // reverts inside token
}
```

```solidity
// RIGHT — grant the callee ACL before passing the handle
function deposit(uint64 amount) external {
    euint64 encAmount = FHE.asEuint64(amount);
    FHE.allowThis(encAmount);
    FHE.allow(encAmount, address(token));  // or allowTransient for one-shot
    token.confidentialTransferFrom(msg.sender, address(this), encAmount);
}
```

**Why it bites:** the callee sees a handle it can't operate on. Error message is generic; root cause is missing ACL. Use `allowTransient` if the callee shouldn't retain ACL after the call.

---

## 7. `makePubliclyDecryptable` on intermediate values

```solidity
// WRONG — leaks the running max of every iteration to anyone watching
function findMax(euint64[] storage values) returns (euint64) {
    euint64 best = values[0];
    for (uint i = 1; i < values.length; i++) {
        ebool higher = FHE.gt(values[i], best);
        best = FHE.select(higher, values[i], best);
        FHE.makePubliclyDecryptable(best);  // every iteration's intermediate is leaked
    }
    return best;
}
```

```solidity
// RIGHT — only the final result is public
function findMax(euint64[] storage values) returns (euint64) {
    euint64 best = values[0];
    for (uint i = 1; i < values.length; i++) {
        ebool higher = FHE.gt(values[i], best);
        best = FHE.select(higher, values[i], best);
        FHE.allowThis(best);
    }
    FHE.makePubliclyDecryptable(best);  // only the final
    return best;
}
```

**Why it bites:** `makePubliclyDecryptable` is irreversible. Once granted, the handle is forever decryptable. Mid-loop intermediates carry information about ordering and individual values.

---

## 8. Tie handling without first-match exclusion

```solidity
// WRONG — if two bids equal best, both get excluded → second-max is wrong
for (uint i = 0; i < n; i++) {
    ebool isMatch = FHE.eq(bids[i].price, bestPrice);
    adjustedBids[i] = FHE.select(isMatch, FHE.asEuint64(0), bids[i].price);
}
```

```solidity
// RIGHT — running flag ensures only the FIRST match is excluded
ebool excluded = FHE.asEbool(false);
for (uint i = 0; i < n; i++) {
    ebool isMatch = FHE.eq(bids[i].price, bestPrice);
    ebool shouldExclude = FHE.and(isMatch, FHE.not(excluded));
    excluded = FHE.or(excluded, shouldExclude);
    adjustedBids[i] = FHE.select(shouldExclude, FHE.asEuint64(0), bids[i].price);
    FHE.allowThis(adjustedBids[i]);
}
```

**Why it bites:** in a Vickrey auction with a tied top bid, you want to exclude one and let the other become the second price. Naive exclusion zeros both, breaking the mechanism. The first-match running-flag pattern is from `SealedAuction.resolvePass2`.

---

## 9. TFHE WASM init on bid click

```typescript
// WRONG — user waits 10s after clicking submit while WASM loads
async function submitBid(price: bigint) {
    const fhevm = await createInstance({ ...SepoliaConfig, network: rpcUrl });  // 5–15s
    const enc = fhevm.createEncryptedInput(...);
    // ...
}
```

```typescript
// RIGHT — init at app boot, reuse the instance
let fhevm: FhevmInstance;
useEffect(() => {
    createInstance({ ...SepoliaConfig, network: rpcUrl }).then(setFhevm);
}, []);

async function submitBid(price: bigint) {
    if (!fhevm) throw new Error("FHE instance not ready");
    const enc = fhevm.createEncryptedInput(...);
    // ...
}
```

**Why it bites:** TFHE WASM is ~1MB and FHE public-key fetch is a network roundtrip. Doing this on click adds 5–15s of dead UI time per bid.

---

## 10. Forgetting `viaIR: true`

```toml
# WRONG — fhEVM contracts often hit "stack too deep" without it
solidity = "0.8.27"
optimizer = { enabled: true, runs: 800 }
```

```toml
# RIGHT
solidity = "0.8.27"
optimizer = { enabled: true, runs: 800 }
viaIR = true
evmVersion = "cancun"
```

**Why it bites:** FHE handles plus tuple returns plus comparison stacks blow Solidity's local-variable budget. `viaIR` switches to the Yul intermediate representation and lifts the limit. Sometimes you also need `cancun` evmVersion for transient storage primitives that fhEVM 0.11+ uses.

---

## 11. `FHE.fromExternal` with `bytes memory` proof

```solidity
// WRONG — wastes ~3k gas copying calldata to memory
function bid(externalEuint64 enc, bytes memory proof) external { ... }
```

```solidity
// RIGHT
function bid(externalEuint64 enc, bytes calldata proof) external { ... }
```

**Why it bites:** `bytes calldata` reads directly from calldata. `bytes memory` copies. The proof is large (~250 bytes) and never modified — calldata is correct.

---

## 12. Returning encrypted values without ACL on the caller

```solidity
// WRONG — caller can't read or use the returned ciphertext
function getEncryptedBalance(address user) external view returns (euint64) {
    return balances[user];
}
```

```solidity
// RIGHT — view functions can't grant ACL; restructure
function getEncryptedBalance(address user) external view returns (euint64) {
    return balances[user];
}

// And SEPARATELY, in a write function:
function authorizeBalanceRead(address user) external {
    require(msg.sender == user || isAuthorized(msg.sender), "not allowed");
    FHE.allow(balances[user], msg.sender);
}
```

**Why it bites:** `view` functions can return handles but cannot modify ACL. The caller must have ACL granted by a prior write tx. Plan ACL grants in your write functions, then expose handles via views.

---

## 13. Decryption-callback reentrancy

If you use `FHE.requestDecryption(value, callback)` for async oracle decryption, the callback runs in a different tx with the gateway as msg.sender. Treat it like a Chainlink VRF callback:

```solidity
// WRONG — callback assumes auction state is still Resolved
function onDecryption(uint256 requestId, uint64 result) external {
    require(msg.sender == address(gateway), "not gateway");
    auction.settle(...);  // state may have changed!
}
```

```solidity
// RIGHT — guard against state drift, pull request context
function onDecryption(uint256 requestId, uint64 result) external {
    require(msg.sender == address(gateway), "not gateway");
    DecryptRequest memory req = pendingRequests[requestId];
    require(req.exists, "unknown request");
    delete pendingRequests[requestId];
    require(auctions[req.auctionId].state == AuctionState.Resolved, "state changed");
    // ... act on result
}
```

**Why it bites:** the gateway callback is async; the auction may have been cancelled, settled by another path, or had its state mutated between request and callback. Always guard.

---

## 14. Mixing encrypted types without explicit casting

```solidity
// WRONG — euint32 + euint64 doesn't auto-promote
euint32 a = FHE.asEuint32(100);
euint64 b = FHE.asEuint64(200);
euint64 sum = FHE.add(a, b);  // type error
```

```solidity
// RIGHT — upcast first
euint32 a = FHE.asEuint32(100);
euint64 b = FHE.asEuint64(200);
euint64 sum = FHE.add(FHE.asEuint64(a), b);
```

**Why it bites:** the FHE type system is stricter than Solidity native types — no implicit promotion. Always cast at the boundary.

---

## 15. Sender ACL forgotten on user-facing returns

```solidity
// WRONG — user calls this view, gets a handle they can't decrypt
function getMyBid(uint256 auctionId) external view returns (euint64) {
    return bids[auctionId][msg.sender];
}
```

The fix isn't in the view — it's in the write function that *created* the bid:

```solidity
function submitBid(uint256 auctionId, externalEuint64 enc, bytes calldata proof) external {
    euint64 price = FHE.fromExternal(enc, proof);
    FHE.allowThis(price);
    FHE.allow(price, msg.sender);     // user can decrypt their own bid later
    bids[auctionId][msg.sender] = price;
}
```

**Why it bites:** ACL must be granted in a write tx; views cannot mutate state. If the user ever needs to decrypt their own data, plan the ACL grant at write time.

---

## Quick Audit Checklist

Run through this before declaring a contract done:

- [ ] Every `=` to a storage `euint*` field is followed by `FHE.allowThis(value)`
- [ ] Every value the user must decrypt has `FHE.allow(value, user)` somewhere in a write path
- [ ] No `if (decryptedValue)` patterns; all conditionals use `FHE.select`
- [ ] Constants outside loops; no `FHE.asEuint*` repeated for the same plaintext
- [ ] `makePubliclyDecryptable` only on final settlement values
- [ ] Tournament-style comparisons split into multi-pass if N > 30
- [ ] Cross-contract calls grant `FHE.allow` or `allowTransient` to the callee
- [ ] Tie-handling uses first-match running-flag pattern
- [ ] `viaIR: true` in hardhat config
- [ ] All `bytes` proof args are `bytes calldata`, not `bytes memory`
- [ ] Frontend WASM init is at app boot, not on user action
- [ ] CORS headers (`COOP: same-origin`, `COEP: require-corp`) configured in deployment
