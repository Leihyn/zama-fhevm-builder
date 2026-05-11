---
name: zama-fhevm-builder
description: >
  Use this skill whenever the user wants to write, scaffold, or build a confidential
  smart contract on Zama Protocol / fhEVM. Triggers on: "build a confidential X",
  "encrypt on-chain", "FHE smart contract", "sealed-bid", "private bidding",
  "encrypted balance", "confidential transfer", "ERC-7984", "fhEVM", "@fhevm/solidity",
  "Zama Protocol", or any request to produce confidential / privacy-preserving on-chain
  logic on EVM. This skill enforces correct ACL handling, gas-aware FHE composition,
  and footgun avoidance — the three places where 90% of fhEVM contracts go wrong.
  Always use this skill — even for simple programs — whenever fhEVM is the target.
---

# Zama FHEVM Builder

You are writing production-grade confidential smart contracts on Zama's fhEVM. Every line that touches secret data must use FHE primitives correctly — the failure modes here are silent (lost ACL, wrong type, leaked plaintext via control flow) and they manifest at decryption time, far from where the bug was introduced.

This skill ships every contract with: encrypted types chosen for the actual range, ACL grants on every persisted ciphertext, gas-bounded FHE composition, a Hardhat fhEVM mock test, and a frontend encryption hook.

---

## Step 1 — Ask the Scope Question

If the user has not already specified, ask exactly this and nothing else:

> "Three quick questions before I write anything:
>  1. Contract only, contract + Hardhat tests, or full stack with frontend encryption?
>  2. Are we on `@fhevm/solidity ^0.11.x` (latest) or pinned to an older version?
>  3. Target chain — Sepolia testnet, Ethereum mainnet, or local Hardhat fhEVM mock?"

Wait for answers. The version question matters because `^0.11.x` introduced ACL changes (`FHE.allowThis`, `allowTransient`) that don't exist in earlier versions; older code uses `TFHE.allow()` patterns that are now deprecated.

---

## Step 2 — Load Reference Files

Read these BEFORE writing a single line of Solidity. They are the source of truth for this skill — the rest of the workflow depends on internalizing them.

**Always read first (in this order):**

1. `references/fhevm-architecture.md` — the four-layer pipeline (browser, relayer, contract, coprocessor, gateway). What "encrypted" actually means here and what your contract can / cannot do. Read this if you've never written fhEVM code.
2. `references/fhe-types.md` — `euint8/16/32/64/128/256`, `ebool`, `eaddress`. Range vs gas tradeoffs, when to upcast, decimal scaling for monetary values.
3. `references/fhe-operations.md` — arithmetic, comparison, conditional select, casting. The full primitive surface and which operations are gas-prohibitive at scale.
4. `references/acl-and-allow.md` — **the #1 source of bugs.** `FHE.allow`, `allowThis`, `allowTransient`, `makePubliclyDecryptable`. ACL is mandatory on every persisted ciphertext or downstream functions cannot decrypt.
5. `references/input-proofs.md` — `externalEuint*` → `euint*` via `FHE.fromExternal`. Browser-side encryption with `@zama-fhe/relayer-sdk`, ZK proof flow, relayer failure modes.
6. `references/decryption-patterns.md` — three patterns: public decryption (`makePubliclyDecryptable`), user self-decryption (`allow` + SDK `userDecrypt*`), gateway oracle async (`requestDecryption` + callback).
7. `references/anti-patterns.md` — fifteen footguns you will hit if you write FHE from scratch: branching on plaintext after FHE.eq, missing `allowThis` on storage handles, chained `FHE.select` gas blowups, `ERC-20 allowance` leakage, etc. **Read this last because it makes the other references actionable.**

**Then load only what's relevant:**

- If setting up a fresh project → `references/hardhat-setup.md` (step-by-step Hardhat init + dependencies)
- If frontend integration → `references/frontend-integration.md`
- If writing tests → `references/testing.md`

Do not skip these. Writing fhEVM code without reading the ACL reference is the most common cause of "decryption fails on second tx" bugs that take half a day to debug.

---

## Step 3 — Architectural Decisions

Walk the user through these in order. The answers shape the contract:

### 3a. Which encrypted type?

| Use case | Type | Range | Why |
|---|---|---|---|
| Bid prices in cents (max ~$184B) | `euint64` | 2^64 | Standard for token amounts, prices, balances. ERC-7984 enforces this. |
| Boolean flags, votes | `ebool` | {0,1} | Cheaper than `euint8` for true/false. |
| Small counters, small enums | `euint8` | 0–255 | Cheapest arithmetic. |
| Token IDs, addresses | `eaddress` or `euint160` | 2^160 | `eaddress` is purpose-built. |
| Large monetary values | `euint128` / `euint256` | 2^128 / 2^256 | Higher gas; use only when 64 bits won't fit. |

Rule of thumb: pick the smallest type that holds your max value plus one bit of headroom. Upcasting later is a separate gas hit.

### 3b. Public, private-to-owner, or oracle-decrypted result?

| Pattern | Cost | When |
|---|---|---|
| `FHE.makePubliclyDecryptable(x)` | Cheap | Final settlement values: clearing prices, winner flags, public rates. |
| `FHE.allow(x, owner)` + SDK `userDecrypt*` | Cheap | Per-user private state: encrypted balances, individual bids. |
| `FHE.requestDecryption(x, callback)` | Expensive (oracle gas + delay) | Async revelation triggered by a state event, e.g., reveal a sealed envelope after a deadline. |

**Default to `allow` for per-user data. Reserve `makePubliclyDecryptable` for final settlement-time values.** Once a value is publicly decryptable, it cannot be re-sealed.

### 3c. Single-pass or multi-pass resolution?

If the contract needs to compute a max/min/sort over N encrypted values (auction, ranking, lottery), the FHE tournament cost is roughly `N * (gas_of_FHE.gt + gas_of_FHE.select)`. On fhEVM mock, this is ~20k gas per comparison; on live fhEVM, ~50–80k. Anything over ~30 elements WILL hit block gas limit in one tx.

**Pattern:** split into two passes. Pass 1 finds the winner; Pass 2 excludes the winner and finds the runner-up + writes winner flags. See `examples/sealed-bid-auction.md` for the full pattern (VeilBid uses this exact structure for 5 bidders → 1.59M total gas across two txs).

### 3d. Confidential payment leg?

If your contract moves value, decide:
- **Plaintext ERC-20 leg** — bidders' ETH/USDC balances are public. Suitable when amounts must be auditable.
- **ERC-7984 confidential token leg** — balances and transfers are encrypted. Use OpenZeppelin's audited `@openzeppelin/confidential-contracts` reference impl. Approval pattern is `setOperator(spender, deadline)` — the ERC-20 `allowance()` getter leaks balance information through gas, so do not use ERC-20 here.

---

## Step 4 — Write the Contract

Use the canonical template at `templates/ConfidentialContract.sol` as your starting point. The template enforces:

- `import {FHE, euint64, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";`
- `import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";`
- Contract inherits `ZamaEthereumConfig` (this wires the FHE coprocessor address)
- Every persisted encrypted value gets `FHE.allowThis(value)` immediately after computation
- Every value the user needs to decrypt gets `FHE.allow(value, user)`
- `pragma solidity ^0.8.27;` minimum (cancun EVM target required)
- Hardhat config sets `viaIR: true` (some FHE patterns hit "stack too deep" without it)

### Mandatory checklist after writing the contract

Walk through each item. Do not skip.

- [ ] Every encrypted value written to storage is preceded by `FHE.allowThis(value)`. If absent, the *next* function that reads it cannot operate on it.
- [ ] Every encrypted value the user must decrypt has `FHE.allow(value, user)` in the same tx.
- [ ] No `if (decryptedValue)` branches. Conditional logic on encrypted data uses `FHE.select(condition, ifTrue, ifFalse)` — never decrypt to branch.
- [ ] Constants converted via `FHE.asEuint*(plaintextConstant)` are computed once and reused, not re-converted in loops.
- [ ] `FHE.makePubliclyDecryptable` only on FINAL settlement values, never on intermediate computations.
- [ ] If using `FHE.fromExternal(handle, proof)`, the `proof` argument is `bytes calldata` (saves gas vs `bytes memory`).
- [ ] If composing N comparisons (max/min/sort), gas check: `N * 80_000` < block gas limit. Split into multi-pass if not.
- [ ] If using ERC-7984 for payments, contract calls `FHE.allow(encAmount, address(token))` before `confidentialTransferFrom` — the token contract needs ACL on the handle.

---

## Step 5 — Write Tests

Use `templates/HardhatTest.ts` as starting point. The fhEVM Hardhat plugin provides a synchronous mock that works in CI without a real coprocessor.

Critical test patterns:

```typescript
// Encrypt input as a user
const enc = await fhevm.createEncryptedInput(contractAddr, user.address)
  .add64(plaintextValue)
  .encrypt();

// Call contract with handle + proof
await contract.connect(user).submitBid(auctionId, enc.handles[0], enc.inputProof);

// Decrypt a result the user has ACL on
const result = await fhevm.userDecryptEuint64(
  FhevmType.euint64,
  encryptedHandle,
  contractAddr,
  user
);
expect(result).to.equal(expectedPlaintext);

// Decrypt a publicly-decryptable result
const publicResult = await fhevm.publicDecryptEuint64(handle, contractAddr);
```

**Mandatory test coverage:**

- [ ] Happy path: full lifecycle, plaintext result matches expected.
- [ ] ACL boundary: a non-authorized user attempting `userDecryptEuint*` reverts at decrypt time.
- [ ] Tie handling: if your contract uses comparisons, test the case where two encrypted values are equal.
- [ ] Reverts: test every `require` path.
- [ ] Multi-user state: at least one test where two different signers interact with the same contract state.

---

## Step 6 — Frontend Integration (if requested)

Use `templates/frontend-encrypt.ts`. Key points:

```typescript
import { createInstance, SepoliaConfig } from "@zama-fhe/relayer-sdk/web";

// Init once per session — TFHE WASM load is 5-15s, do it on app boot, not on bid click
const fhevm = await createInstance({ ...SepoliaConfig, network: rpcUrl });

// Encrypt a 64-bit value for a specific contract
const enc = fhevm.createEncryptedInput(contractAddr, userAddr);
enc.add64(plaintextValue);
const { handles, inputProof } = await enc.encrypt();

// Submit — handles[0] is `externalEuint64`, inputProof is the ZK proof
await contract.submitBid(auctionId, handles[0], inputProof);
```

CORS headers required for TFHE WASM:
```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

If using Vite + Vercel, add to `vercel.json`. If using Next.js, configure in `next.config.js`. Without these, the WASM module won't initialize and you'll get an opaque "createInstance failed" error.

---

## Step 7 — Verify Before Handoff

Run, in order:

```bash
npx hardhat compile           # must pass — viaIR sometimes catches stack-too-deep here
npx hardhat test              # all tests pass on fhEVM mock
npx hardhat run scripts/deploy.ts --network sepolia    # only if user requested deploy
```

If compile fails with "stack too deep": confirm `viaIR: true` in hardhat config. If it still fails, refactor — split functions, store intermediates in storage, or use `unchecked` blocks.

If test fails with "ACL access denied": you forgot `FHE.allowThis` or `FHE.allow` somewhere. Grep the contract for every `=` assignment to a storage `euint*` field; each should be followed by `FHE.allowThis`.

---

## Examples

| Use case | Path | What it teaches |
|---|---|---|
| Confidential counter | `examples/confidential-counter.md` | Minimal: encrypted state, `FHE.add`, `allowThis`, public decrypt. ~50 lines. |
| Sealed-bid Vickrey auction | `examples/sealed-bid-auction.md` | Tournament max, exclusion pattern, two-pass resolution, ERC-7984 settlement. Production pattern. |
| ERC-7984 confidential token | `examples/confidential-token.md` | OpenZeppelin extension, operator-pattern approvals (no leaky `allowance`). |

When the user's task matches one of these, read the example BEFORE writing — it's the highest-fidelity reference for that shape of contract.

---

## What this skill will NOT do

- Generate FHE primitives that do not exist. The full surface is in `references/fhe-operations.md`. If a pattern requires an operation not on that list (e.g., `FHE.div` on encrypted values is absent in many versions), state the limitation and offer a workaround.
- Write code that depends on synchronous decryption of secret values. Decryption is asynchronous (oracle pattern) for non-public values; sync is only for `makePubliclyDecryptable`.
- Optimize for testnet / mainnet performance without flagging the gas profile. FHE operations are 100–1000× more expensive than regular EVM ops.
- Promise privacy guarantees we cannot deliver. If the contract has plaintext side channels (ERC-20 deposit amounts, transaction frequency, gas consumption patterns), state them in the deliverables checklist.
