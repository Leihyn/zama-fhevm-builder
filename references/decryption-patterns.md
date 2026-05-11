# Decryption Patterns — getting plaintext back, safely

There are three ways to convert a ciphertext back to plaintext. Each has a different trust profile, latency, and gas cost. Pick the right one for the data shape.

## The Three Patterns

| Pattern | Latency | Gas | Trust | Use when |
|---|---|---|---|---|
| Public decryption (`makePubliclyDecryptable` + gateway) | Async (~30s) | Cheap on-chain | Public — anyone can decrypt | Final settlement values: clearing prices, winner flags |
| User self-decryption (`allow` + SDK `userDecrypt*`) | Async (~5s) | Cheap on-chain | Per-user — only the granted user | Personal state: encrypted balances, individual bids |
| Oracle async decryption (`requestDecryption` + callback) | Async (1+ blocks) | Expensive — pays oracle | Trusted gateway | Triggered reveal: sealed envelope, time-locked unlock |

There is **no synchronous decryption from inside a contract** for non-public values. If your control flow needs a plaintext value to branch, you cannot get it in the same tx — restructure to use `FHE.select` (see `anti-patterns.md` § 1).

## Pattern 1: Public Decryption

For values that should be readable by anyone after a known event (auction settlement, vote close, time deadline).

### Contract side

```solidity
function resolvePass2(uint256 auctionId) external {
    // ... compute the encrypted clearing price via FHE ops ...
    a.settlementPrice = secondPrice;
    FHE.allowThis(a.settlementPrice);
    FHE.makePubliclyDecryptable(a.settlementPrice);  // the irreversible call

    // Publicly decryptable values are read off-chain via the Zama gateway
}
```

**`makePubliclyDecryptable` is one-way.** Once granted, the handle is forever decryptable. Only call this on truly final values: the clearing price, the winner flag, the settlement verification result. Never on intermediates.

### Off-chain decryption

```typescript
const handle = await contract.getSettlementPrice(auctionId);
const plaintext = await fhevm.publicDecryptEuint64(handle, contractAddr);
console.log(`Clearing price: ${plaintext}`);
```

The gateway returns the plaintext after a short async delay (~30s on Sepolia). No user signature required — anyone can call this for a publicly-decryptable handle.

## Pattern 2: User Self-Decryption

For values where exactly one user (or a fixed set) should be able to read.

### Contract side

```solidity
function getMyBalance() external returns (euint64) {
    euint64 balance = balances[msg.sender];
    FHE.allowThis(balance);                  // contract retains ACL
    FHE.allow(balance, msg.sender);          // sender can now decrypt
    return balance;
}
```

The user must call this in a write tx (or have a write tx grant ACL). View functions cannot grant ACL.

### Off-chain decryption

```typescript
import { FhevmType } from "@zama-fhe/relayer-sdk/web";

const handle = await contract.getMyBalance.staticCall({ from: user.address });
const plaintext = await fhevm.userDecryptEuint64(
  FhevmType.euint64,
  handle,
  contractAddr,
  user
);
```

The SDK requires the user to sign a EIP-712 message proving identity, then the gateway returns the plaintext encrypted under a key only the user can use.

### Granting decryption to a different address

```solidity
function revealForCompliance(uint256 auctionId, address regulator) external {
    require(msg.sender == winner || msg.sender == seller, "not authorized");
    FHE.allow(winningBid, regulator);  // regulator can now decrypt
}
```

The regulator's later `userDecryptEuint64` call works because their address is on the ACL.

## Pattern 3: Oracle Async Decryption (request + callback)

For values that should reveal under contract-defined conditions (e.g., open an envelope after a deadline triggered by an event).

### Contract side

```solidity
import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {FhevmGatewayCaller} from "@fhevm/solidity/gateway/FhevmGatewayCaller.sol";

contract SealedEnvelope is FhevmGatewayCaller {
    struct Request {
        bool exists;
        uint256 envelopeId;
    }

    mapping(uint256 => Request) public pendingRequests;
    mapping(uint256 => uint64) public revealedValues;

    function reveal(uint256 envelopeId) external {
        require(block.timestamp >= envelopes[envelopeId].deadline, "too early");
        euint64 sealedValue = envelopes[envelopeId].value;

        uint256 requestId = FHE.requestDecryption(
            sealedValue,
            this.onDecryptionResult.selector
        );
        pendingRequests[requestId] = Request({ exists: true, envelopeId: envelopeId });
    }

    function onDecryptionResult(uint256 requestId, uint64 result) external {
        // ALWAYS guard: only gateway can call, request must exist
        require(msg.sender == address(GATEWAY), "not gateway");
        Request memory req = pendingRequests[requestId];
        require(req.exists, "unknown request");
        delete pendingRequests[requestId];

        revealedValues[req.envelopeId] = result;
        emit Revealed(req.envelopeId, result);
    }
}
```

### Critical guards on the callback

- **`msg.sender == GATEWAY`** — only the gateway can deliver decryptions.
- **`pendingRequests[requestId].exists`** — prevents replay or unknown-request injection.
- **State drift** — between request and callback, the contract state may have changed. The callback should re-validate any state-dependent logic.
- **Idempotency** — `delete pendingRequests[requestId]` before acting prevents double-callback.

See `anti-patterns.md` § 13.

### Cost

Oracle decryption costs ~200k+ gas just for the request, plus the gateway's gas to deliver the callback (paid by the gateway, but you may need to fund a meta-tx wrapper or pay via prepayment). Use sparingly.

## Pattern Selection Decision Tree

```
Is the value MEANT to be public after a known event?
├── Yes → Pattern 1 (makePubliclyDecryptable)
│        Examples: clearing price, vote tally, winner flag
└── No → Does ONE user (or a known set) need to decrypt?
         ├── Yes → Pattern 2 (allow + userDecrypt)
         │        Examples: encrypted balance, individual bid, private DM
         └── No → Does the contract ITSELF need plaintext to act?
                  └── Yes → Pattern 3 (requestDecryption + callback)
                           Examples: sealed envelope reveal, time-locked unlock
```

If you're tempted to use Pattern 3 to "decrypt and branch," stop. That's pattern 1 in disguise — decrypt publicly and branch off-chain in a follow-up tx, OR use `FHE.select` to do the branch on ciphertext.

## Common Mistakes

- **Returning a handle without ACL** — the user gets a `bytes32` they can't decrypt. Plan ACL in a write tx (Pattern 2), not in a view.
- **`makePubliclyDecryptable` on intermediates** — leaks ordering information. Only on final settlement values.
- **Gateway callback without state-drift guard** — settle gets called twice or in an inconsistent state. Always guard.
- **Synchronous decryption assumption** — if a user request says "decrypt and use the value," explain that it's async and design accordingly.
