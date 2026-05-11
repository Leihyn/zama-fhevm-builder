# Testing fhEVM Contracts — Hardhat plugin patterns

The `@fhevm/hardhat-plugin` provides a synchronous mock that runs in CI without a real coprocessor. Tests written against the mock should pass against live fhEVM with one caveat: **the mock is more forgiving on ACL.** Always grant `FHE.allowThis` and `FHE.allow` explicitly even if a test passes without them on mock — they will be required on Sepolia / mainnet.

## Setup

`hardhat.config.ts`:

```typescript
import "@fhevm/hardhat-plugin";
import "@nomicfoundation/hardhat-chai-matchers";
import "@nomicfoundation/hardhat-ethers";

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.27",
    settings: {
      optimizer: { enabled: true, runs: 800 },
      viaIR: true,
      evmVersion: "cancun",
    },
  },
  networks: {
    hardhat: { chainId: 31337 },
    sepolia: { url: process.env.SEPOLIA_RPC_URL, accounts: [process.env.PRIVATE_KEY!] },
  },
};
```

`viaIR: true` is mandatory for most fhEVM contracts — without it, Solidity hits "stack too deep" on tuple returns combined with FHE handle stacks.

## Test File Skeleton

```typescript
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin/types";

describe("MyConfidentialContract", function () {
  let contract: any;
  let owner: any, alice: any, bob: any;

  beforeEach(async function () {
    [owner, alice, bob] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("MyConfidentialContract");
    contract = await Factory.deploy();
    await contract.waitForDeployment();
  });

  // ... tests
});
```

## Encrypting an Input in Tests

```typescript
it("accepts encrypted input", async function () {
  const contractAddr = await contract.getAddress();

  // Use the fhevm.createEncryptedInput helper — synchronous on mock
  const enc = await fhevm.createEncryptedInput(contractAddr, alice.address);
  enc.add64(1000n);  // encrypt 1000 as euint64
  const encrypted = await enc.encrypt();

  await contract.connect(alice).submitValue(encrypted.handles[0], encrypted.inputProof);
});
```

For multiple inputs in one tx:

```typescript
const enc = await fhevm.createEncryptedInput(contractAddr, alice.address);
enc.add64(price);
enc.add32(quantity);
const { handles, inputProof } = await enc.encrypt();
await contract.connect(alice).placeOrder(handles[0], handles[1], inputProof);
```

## Decrypting a Result in Tests

### User decryption (requires the user to have ACL)

```typescript
import { FhevmType } from "@fhevm/hardhat-plugin/types";

it("user can decrypt their balance", async function () {
  // ... setup that grants alice ACL ...

  const handle = await contract.connect(alice).getMyBalance.staticCall();
  const balance = await fhevm.userDecryptEuint(
    FhevmType.euint64,
    handle,
    await contract.getAddress(),
    alice
  );
  expect(balance).to.equal(1000n);
});
```

### Public decryption (handle has been `makePubliclyDecryptable`)

```typescript
const handle = await contract.getClearingPrice(auctionId);
const price = await fhevm.publicDecryptEuint(
  FhevmType.euint64,
  handle,
  await contract.getAddress()
);
expect(price).to.equal(9890n);
```

## Mandatory Test Coverage

For any confidential contract, write at least these tests:

### 1. Happy path

```typescript
it("happy path: full lifecycle produces expected plaintext", async function () {
  // Setup
  const enc = await fhevm.createEncryptedInput(contractAddr, alice.address);
  enc.add64(100n);
  const { handles, inputProof } = await enc.encrypt();
  await contract.connect(alice).deposit(handles[0], inputProof);

  // Action
  await contract.connect(alice).withdraw();

  // Assert encrypted state matches
  const balanceHandle = await contract.connect(alice).getMyBalance.staticCall();
  const balance = await fhevm.userDecryptEuint(
    FhevmType.euint64, balanceHandle, contractAddr, alice
  );
  expect(balance).to.equal(0n);
});
```

### 2. ACL boundary — non-authorized decryption fails

```typescript
it("non-authorized user cannot decrypt others' encrypted state", async function () {
  // Alice deposits
  // ... setup ...

  // Bob tries to decrypt Alice's balance handle
  const aliceBalanceHandle = await contract.connect(alice).getMyBalance.staticCall();
  await expect(
    fhevm.userDecryptEuint(FhevmType.euint64, aliceBalanceHandle, contractAddr, bob)
  ).to.be.rejected;  // ACL denial
});
```

### 3. Tie / equality handling

```typescript
it("handles equal encrypted values correctly", async function () {
  // Submit two equal bids
  // ... assert tie-handling logic produces deterministic result ...
});
```

### 4. Reverts on plaintext-side checks

```typescript
it("reverts when caller is not authorized", async function () {
  await expect(contract.connect(bob).privilegedAction()).to.be.revertedWith("not owner");
});
```

### 5. Multi-user state interaction

```typescript
it("two users with different encrypted balances do not interfere", async function () {
  // Alice deposits 100
  // Bob deposits 200
  // Both decrypt their own balance separately
  // Assert each gets the correct value
});
```

## Patterns from VeilBid (canonical reference)

VeilBid's test file (27 tests) covers:

- Lifecycle states (Open → Closed → ResolvedPass1 → Resolved → Settled)
- Per-bidder ACL boundaries (only bidders can decrypt their own bids)
- Compliance ACL grant (regulator can decrypt after `revealForCompliance`)
- Tie handling (two bidders with the same max price → one excluded, settlement at the tied price)
- Cancellation when below `minBidders`
- Refund flow on cancelled auctions
- ERC-7984 operator authorization required
- Reserve price enforcement (revert when settlement < reserve)

Study `test/SealedAuction.ts` in the VeilBid repo for the full patterns.

## Common Test Pitfalls

### "decryption fails" on a value that should work

Almost always missing `FHE.allowThis` or `FHE.allow` in the contract. Trace back: when was the encrypted value last written to storage? Did the function that wrote it call `FHE.allowThis(value)`?

### Test passes on mock, fails on Sepolia

The mock auto-grants some ACL the live coprocessor doesn't. Add explicit `FHE.allowThis` everywhere; deploy to Sepolia and run an integration smoke test before declaring done.

### Gas estimates wildly off

The mock skips actual FHE computation; gas reports show plaintext-equivalent costs. Don't size production deployments off mock gas. Use the `gas-reporter` plugin AFTER a Sepolia run for realistic numbers.

### Time-based logic flakes

Use `ethers.provider.send("evm_increaseTime", [seconds])` and `evm_mine` to deterministically advance time — never rely on real wall clock.

```typescript
await ethers.provider.send("evm_increaseTime", [3600]);
await ethers.provider.send("evm_mine", []);
```

## Sample Test File Structure (Vickrey auction)

```typescript
describe("ConfidentialAuction", function () {
  describe("Bidding", function () {
    it("accepts a valid encrypted bid");
    it("rejects bids above maxPrice (clamps to zero)");
    it("rejects double-bids from the same address");
    it("rejects bids from the seller");
    it("rejects bids after the deadline");
  });

  describe("Resolution", function () {
    it("findMax via Pass 1 produces the encrypted highest bid");
    it("Pass 2 excludes the winner and finds the second price");
    it("handles ties via first-match exclusion");
  });

  describe("Settlement", function () {
    it("transfers tokens to winner and second price to seller");
    it("refunds losers their full encrypted deposit");
    it("reverts if seller claims wrong winner index");
    it("reverts if seller claims wrong settlement price");
    it("reverts if settlement below reserve price");
  });

  describe("Compliance", function () {
    it("winner can grant regulator decryption access");
    it("seller can grant regulator decryption access");
    it("non-winner/non-seller cannot grant access");
    it("regulator can decrypt the winning bid via SDK");
  });

  describe("Cancellation & Refunds", function () {
    it("auto-cancels below minBidders");
    it("seller can cancel before any bids");
    it("bidders refund correctly on cancelled auction");
  });
});
```
