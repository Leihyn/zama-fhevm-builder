# Input Proofs — getting client-encrypted data on-chain

The Zama Protocol's defining property is that the chain never sees plaintext secrets. Users encrypt client-side, prove the ciphertext was correctly formed, and submit only ciphertext + proof. This file covers the full handshake.

## The Flow at a Glance

```
Browser                    Relayer                   Contract
-------                    -------                   --------
1. User types value
2. createEncryptedInput(...)
3. add64(value)
4. encrypt() ───── ZK proof request ──→
                   verifies key + value
                   returns: handles[], inputProof
5. submit tx (handles[0], inputProof) ──────────────→ FHE.fromExternal(...)
                                                       verifies proof against
                                                       FHE coprocessor
                                                       returns euint64
```

The relayer is the trust-minimized intermediary. It verifies the user holds the FHE public key correctly and that the ciphertext is well-formed. The contract verifies the relayer's attestation via `FHE.fromExternal`.

## Browser Side (`@zama-fhe/relayer-sdk`)

### Initialization

```typescript
import { createInstance, SepoliaConfig } from "@zama-fhe/relayer-sdk/web";

// One per session — cache it
const fhevm = await createInstance({
  ...SepoliaConfig,
  network: "https://ethereum-sepolia-rpc.publicnode.com"  // or your custom RPC
});
```

`createInstance` does three things:
1. Loads TFHE WebAssembly (~1MB, slow first time).
2. Fetches the FHE public key from the chain.
3. Returns an `FhevmInstance` with `createEncryptedInput`, `userDecryptEuint*`, `publicDecryptEuint*`.

Init is **slow** (5–15s). Do it at app boot, not on user action. See `anti-patterns.md` § 9.

### Encrypting an Input

```typescript
const enc = fhevm.createEncryptedInput(
  contractAddr,    // the contract that will consume this input
  userAddr         // the user submitting it
);
enc.add64(plaintextPriceInCents);  // for a euint64 input
const { handles, inputProof } = await enc.encrypt();
```

The `(contractAddr, userAddr)` pair is bound into the proof — the resulting handle can only be consumed by that contract on behalf of that user. Submitting it to a different contract reverts.

For multiple inputs per tx, call `add*` multiple times before `encrypt()`:

```typescript
const enc = fhevm.createEncryptedInput(contractAddr, userAddr);
enc.add64(price);
enc.add32(quantity);
enc.addBool(isMarketOrder);
const { handles, inputProof } = await enc.encrypt();
// handles[0] = price euint64
// handles[1] = quantity euint32
// handles[2] = isMarketOrder ebool
// inputProof = single proof covering all three
```

### Submission

```typescript
// Solidity: submitBid(uint256 auctionId, externalEuint64 encPrice, bytes calldata proof)
await contract.submitBid(auctionId, handles[0], inputProof);
```

`handles[i]` is a `bytes32` representing the encrypted handle. `inputProof` is a `bytes`-shaped ZK proof. Pass them as the two trailing arguments per encrypted input.

### Add Functions Reference

```typescript
enc.addBool(value: boolean)    // → externalEbool
enc.add8(value: bigint)        // → externalEuint8     (range 0–255)
enc.add16(value: bigint)       // → externalEuint16    (range 0–65535)
enc.add32(value: bigint)       // → externalEuint32    (range 0–4.29B)
enc.add64(value: bigint)       // → externalEuint64    (range 0–1.84e19)
enc.add128(value: bigint)      // → externalEuint128
enc.add256(value: bigint)      // → externalEuint256
enc.addAddress(value: string)  // → externalEaddress
```

## Contract Side

### Function Signature Convention

```solidity
function submitBid(
    uint256 auctionId,
    externalEuint64 encPrice,    // the handle from handles[0]
    bytes calldata proof          // the inputProof — ALWAYS calldata, never memory
) external {
    euint64 price = FHE.fromExternal(encPrice, proof);
    // `price` is now a verified euint64 the contract can operate on
}
```

For multiple inputs, all share one proof:

```solidity
function placeOrder(
    externalEuint64 encPrice,
    externalEuint32 encQuantity,
    externalEbool   encIsMarket,
    bytes calldata  proof
) external {
    euint64 price    = FHE.fromExternal(encPrice, proof);
    euint32 quantity = FHE.fromExternal(encQuantity, proof);
    ebool isMarket   = FHE.fromExternal(encIsMarket, proof);
    // ...
}
```

### What `fromExternal` Verifies

- The handle was issued by the configured FHE coprocessor (via Zama relayer attestation).
- The input was encrypted under the chain's current FHE public key.
- The (contract, user) pair encoded in the handle matches msg.sender and address(this) at call time. **A handle generated for contract A cannot be consumed by contract B.**
- The proof is fresh (not replayed across txs — proofs are single-use).

### Failure Modes

- **`fromExternal` reverts** with a non-obvious error: usually means the proof is stale, the handle was for a different contract/user, or the relayer attestation has expired. Check that the `(contractAddr, userAddr)` in the browser matches what's in the tx.
- **Relayer unreachable** during `encrypt()`: the SDK throws. Implement retry with exponential backoff (5 attempts, 3s/6s/12s/24s/48s is reasonable).
- **WASM init failure**: usually CORS. Check Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy headers (see `frontend-integration.md`).

## Relayer URLs

| Network | Relayer endpoint |
|---|---|
| Ethereum Sepolia | `relayer.testnet.zama.org` (configured by `SepoliaConfig`) |
| Ethereum Mainnet | check Zama docs at deploy time — endpoint and key may change |
| Local Hardhat fhEVM mock | mock relayer included in `@fhevm/hardhat-plugin` — no network call |

## Range Constraints in Browser

If the user submits a value outside the type's range, the SDK throws BEFORE the relayer call:

```typescript
enc.add8(300n);  // throws: value 300 exceeds euint8 max 255
```

This catches user-side range errors early. Don't rely on this for security — the contract should still range-check via `FHE.le(value, max)` at submit time, in case a malicious client bypasses the SDK.

## Worked Example — Encrypted Bid Submission

Browser:

```typescript
async function submitEncryptedBid(
  auctionId: bigint,
  priceInCents: bigint,
  bidder: ethers.Wallet,
  contract: ethers.Contract,
  fhevm: FhevmInstance
) {
  const contractAddr = await contract.getAddress();
  let encrypted;

  // 5-attempt retry — relayer can be flaky
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const enc = fhevm.createEncryptedInput(contractAddr, bidder.address);
      enc.add64(priceInCents);
      encrypted = await enc.encrypt();
      break;
    } catch (e) {
      if (attempt === 5) throw e;
      await new Promise(r => setTimeout(r, attempt * 3000));
    }
  }

  const tx = await contract.connect(bidder).submitBid(
    auctionId,
    encrypted.handles[0],
    encrypted.inputProof,
    { gasLimit: 5_000_000 }
  );
  return tx.wait();
}
```

Solidity:

```solidity
function submitBid(
    uint256 auctionId,
    externalEuint64 encPrice,
    bytes calldata proof
) external {
    euint64 price = FHE.fromExternal(encPrice, proof);

    // Range check — FHE.le returns ebool, FHE.select clamps invalid bids to zero
    ebool inRange = FHE.le(price, FHE.asEuint64(maxPrice));
    euint64 valid = FHE.select(inRange, price, FHE.asEuint64(0));

    FHE.allowThis(valid);
    FHE.allow(valid, msg.sender);

    bids[auctionId].push(Bid({ bidder: msg.sender, price: valid }));
}
```
