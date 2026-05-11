# FHEVM Architecture — how FHE works on-chain

Before writing a confidential contract, understand the four moving pieces. This is the mental model the rest of this skill assumes.

## The pipeline

```
Browser  →  Zama Relayer  →  Smart Contract  →  FHE Coprocessor  →  Gateway
   ↑                                                                   ↓
   └─────────────── plaintext returned (selective) ─────────────────────┘
```

Each layer has one job. If you understand which job belongs where, the API surface stops being confusing.

### 1. Browser (or any client)

Where plaintext lives. Where TFHE WebAssembly runs. Where the user types `9890` into a form.

- The plaintext value never leaves this machine
- TFHE WASM (`@zama-fhe/relayer-sdk`) encrypts the value under the chain's FHE public key
- Output: a ciphertext handle (`bytes32`) plus a ZK proof attesting the ciphertext is well-formed and bound to a specific (contract, user) pair

### 2. Zama Relayer

A trust-minimized verifier. It checks the ZK proof produced by the browser, attests that the ciphertext is valid input for the specified contract, and returns a verified handle.

- Today the relayer is centralized (operated by Zama). It cannot decrypt anything; its only job is proof verification
- The roadmap moves toward a decentralized relayer set
- For your contract: the relayer is transparent. You don't call it. The browser SDK does

### 3. Smart contract (`@fhevm/solidity`)

Runs on a normal EVM chain (Sepolia today, mainnet future). The Solidity surface looks like:

```solidity
import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

contract MyContract is ZamaEthereumConfig {
    mapping(address => euint64) balances;

    function deposit(externalEuint64 enc, bytes calldata proof) external {
        euint64 amount = FHE.fromExternal(enc, proof);  // verify the relayer's proof
        balances[msg.sender] = amount;
        FHE.allowThis(amount);              // contract retains operate rights
        FHE.allow(amount, msg.sender);      // user retains decrypt rights
    }
}
```

The contract never sees plaintext. It operates on `euint*` handles. When it calls `FHE.add`, `FHE.gt`, `FHE.select`, etc., those operations are dispatched to the FHE coprocessor.

The `ZamaEthereumConfig` base contract wires the coprocessor address. Inherit it on every confidential contract.

### 4. FHE coprocessor

An off-chain service that performs the actual homomorphic computation. When your contract calls `FHE.add(a, b)`, the coprocessor receives the two ciphertext handles, performs the addition on encrypted data, and returns a new handle to the contract.

- Operations are 100–1000× slower than plaintext EVM ops (in gas)
- The coprocessor never decrypts
- The contract trusts the coprocessor via cryptographic attestation

### 5. Gateway (for decryption)

The only path from ciphertext back to plaintext. Three patterns:

- **Public decryption**: contract calls `FHE.makePubliclyDecryptable(value)`. Anyone can ask the gateway to decrypt this handle. Irreversible.
- **User decryption**: contract calls `FHE.allow(value, user)`. The user signs an EIP-712 permit and asks the gateway to decrypt this handle for them only.
- **Async oracle decryption**: contract calls `FHE.requestDecryption(value, callback)`. The gateway decrypts and posts the plaintext back via a callback function.

The gateway is a Zama-operated service today. Same trust-minimization roadmap as the relayer.

## What "encrypted" actually means here

TFHE (Torus FHE) is the encryption scheme. Two properties matter:

1. **Homomorphism**: addition, multiplication, comparison, conditional logic can be performed on ciphertexts and produce a new ciphertext whose plaintext equals the operation on the original plaintexts. No decryption needed.
2. **Verifiability**: ZK proofs attest that ciphertexts are well-formed without revealing plaintext.

You don't need to understand TFHE internals to write contracts. You need to know:

- Encrypted types (`euint8/16/32/64/128/256`, `ebool`, `eaddress`) are referenced by 32-byte handles, not by their plaintext values
- Every operation produces a NEW handle. The old handles still exist but become orphaned
- Each handle has an ACL (Access Control List) controlling who can decrypt it

## What this means for contract patterns

### You CAN'T

- Decrypt secret values inside the contract to branch on them
- Compare an encrypted value to a plaintext one without explicit casting
- Run a `for` loop that touches an encrypted value many times without paying gas N times
- Use `if (decryptedValue)` patterns — there is no such thing as decrypted value at the contract layer

### You CAN

- Conditional logic on ciphertext using `FHE.select(condition_ebool, ifTrue, ifFalse)`
- Tournament/sorting algorithms over encrypted arrays (with O(N) gas per pass)
- Selective disclosure: contract decides who gets to decrypt what, post-trade
- Equality checks for off-chain verification (the result is itself a ciphertext)

## How a typical contract flows

```
1. User submits encrypted input via submitX(externalEuint64, bytes proof)
2. Contract verifies proof via FHE.fromExternal, gets a euint64 handle
3. Contract operates on the handle: arithmetic, comparison, select
4. Contract stores the result handle in storage
5. Contract grants ACL: allowThis (so it can read later), allow (so user can decrypt)
6. Some final operation makes a specific value publicly decryptable
7. Off-chain reader queries the gateway, gets plaintext for the publicly-decryptable handle
```

The whole show is the FHE primitives + the ACL discipline. Everything else is standard Solidity.

## Gas profile

Operations rough order on Sepolia (mid-2026):

| Op | Plaintext EVM | FHE equivalent | Ratio |
|---|---|---|---|
| `+` on uint64 | ~6 gas | `FHE.add(euint64,euint64)` ~50,000 gas | ~8000× |
| `==` on uint64 | ~3 gas | `FHE.eq(euint64,euint64)` ~80,000 gas | ~26,000× |
| `>` on uint64 | ~3 gas | `FHE.gt(euint64,euint64)` ~80,000 gas | ~26,000× |
| Conditional select | ~3 gas | `FHE.select(ebool,euint64,euint64)` ~50,000 gas | ~16,000× |

What this means: any algorithm that does O(N²) work on encrypted values will hit block gas limit quickly. Design for O(N) over encrypted state.

## The full mental model in one paragraph

The Zama Protocol is "EVM with an FHE coprocessor." Your Solidity contract holds ciphertext handles. Operations on handles dispatch to the FHE coprocessor which manipulates the underlying ciphertexts without decrypting. Decryption happens only via the gateway, gated by an on-chain ACL that the contract controls. Users encrypt inputs in their browser via TFHE WASM and submit ciphertext plus a ZK proof. The relayer verifies the proof. The contract verifies the relayer's attestation via `FHE.fromExternal`. The plaintext value never leaves the user's device unless the contract explicitly chooses to publicly decrypt it.

That's the whole protocol. Everything in this skill is downstream of those four sentences.
