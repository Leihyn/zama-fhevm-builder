# Example: Confidential Counter

The minimal fhEVM example. A contract maintains a per-user encrypted counter that only the user can read.

This is the "Hello World" of fhEVM — read it first if you've never written confidential Solidity.

## What it teaches

- `euint64` encrypted storage
- `FHE.add` arithmetic
- `FHE.allowThis` for the contract
- `FHE.allow(value, user)` for the user
- One-input ZK proof handling

## The Contract

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

contract ConfidentialCounter is ZamaEthereumConfig {
    mapping(address => euint64) private counters;

    /// @notice Increment caller's encrypted counter by an encrypted amount
    function increment(externalEuint64 encAmount, bytes calldata proof) external {
        euint64 amount = FHE.fromExternal(encAmount, proof);
        euint64 next = FHE.add(counters[msg.sender], amount);

        counters[msg.sender] = next;
        FHE.allowThis(next);
        FHE.allow(next, msg.sender);
    }

    /// @notice Returns the caller's encrypted counter handle
    function getMyCounter() external view returns (euint64) {
        return counters[msg.sender];
    }
}
```

## What's happening

1. **`FHE.fromExternal(encAmount, proof)`** — verifies the user's ZK proof and converts the browser-encrypted handle to an internal `euint64`. Reverts if the proof is invalid or stale.
2. **`FHE.add(counters[msg.sender], amount)`** — adds two encrypted values. Wraps modulo 2^64 on overflow (no native overflow check).
3. **`counters[msg.sender] = next`** — stores the new ciphertext handle.
4. **`FHE.allowThis(next)`** — without this, the next call to `increment` cannot operate on `counters[msg.sender]`.
5. **`FHE.allow(next, msg.sender)`** — without this, the user's SDK call to `userDecryptEuint64` will fail.

## The Test

```typescript
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin/types";

describe("ConfidentialCounter", function () {
  it("increments encrypted counter and user can decrypt the running total", async function () {
    const [alice] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("ConfidentialCounter");
    const counter = await Factory.deploy();
    const counterAddr = await counter.getAddress();

    // Increment by 10
    let enc = await fhevm.createEncryptedInput(counterAddr, alice.address);
    enc.add64(10n);
    let e = await enc.encrypt();
    await counter.connect(alice).increment(e.handles[0], e.inputProof);

    // Increment by 25
    enc = await fhevm.createEncryptedInput(counterAddr, alice.address);
    enc.add64(25n);
    e = await enc.encrypt();
    await counter.connect(alice).increment(e.handles[0], e.inputProof);

    // Decrypt and assert
    const handle = await counter.connect(alice).getMyCounter();
    const total = await fhevm.userDecryptEuint(FhevmType.euint64, handle, counterAddr, alice);
    expect(total).to.equal(35n);
  });
});
```

## The Frontend

```typescript
import { createInstance, SepoliaConfig, FhevmType } from "@zama-fhe/relayer-sdk/web";

const fhevm = await createInstance({
  ...SepoliaConfig,
  network: "https://ethereum-sepolia-rpc.publicnode.com",
});

async function increment(amount: bigint) {
  const contractAddr = await counter.getAddress();
  const userAddr = await signer.getAddress();

  const enc = fhevm.createEncryptedInput(contractAddr, userAddr);
  enc.add64(amount);
  const { handles, inputProof } = await enc.encrypt();

  await counter.connect(signer).increment(handles[0], inputProof);
}

async function showMyTotal() {
  const handle = await counter.getMyCounter();
  const total = await fhevm.userDecryptEuint(FhevmType.euint64, handle, contractAddr, signer);
  console.log(`Your total: ${total}`);
}
```

## Why this example matters

Every fhEVM contract is a variation on this pattern:

1. Accept an encrypted input via `externalEuint*` + proof
2. Convert via `FHE.fromExternal`
3. Operate via FHE primitives (`add`, `select`, `gt`, etc.)
4. Persist via storage write
5. Grant ACL to contract (`allowThis`) and user (`allow`)
6. Expose via view function

If you can't write this from memory, re-read `references/acl-and-allow.md` before attempting anything more complex.
