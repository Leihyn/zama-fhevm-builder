# Example: ERC-7984 Confidential Token

A confidential ERC-20-like token where balances and transfers are encrypted. Built on OpenZeppelin's audited reference implementation — extends in 30 lines.

## What it teaches

- `@openzeppelin/confidential-contracts` ERC-7984 inheritance
- Operator-pattern approvals (no leaky `allowance` getter)
- Encrypted minting
- Why ERC-20 allowances leak balance information for confidential tokens

## The Contract

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @title ConfidentialToken — encrypted balances on Zama fhEVM
contract ConfidentialToken is ZamaEthereumConfig, ERC7984 {
    constructor() ERC7984("Confidential USD", "cUSD", "") {}

    /// @notice Demo mint — open in testnet, replace in production
    function mint(address to, uint64 amount) external {
        euint64 encAmount = FHE.asEuint64(amount);
        FHE.allowThis(encAmount);
        _mint(to, encAmount);
    }
}
```

That's the entire token. ERC-7984 handles balance storage, operator approvals, and `confidentialTransfer` / `confidentialTransferFrom` internally.

## The Operator Pattern (the key API difference)

In ERC-20:
```solidity
token.approve(spender, 100);                          // public
spender.transferFrom(holder, recipient, encAmount);   // public allowance leaks balance
```

In ERC-7984:
```solidity
token.setOperator(spender, untilTimestamp);                 // boolean grant
spender.confidentialTransferFrom(holder, recipient, encAmount);
// no allowance() getter exists; the only operator info exposed is isOperator(holder, spender) → bool
```

**Why this matters:** with encrypted balances, partial allowance consumption leaks information through gas and remaining-allowance state. ERC-7984 closes this side channel by replacing fungible allowances with a binary operator grant: either spender can pull any encrypted amount up to `untilTimestamp`, or they can't.

## Usage from a Consumer Contract

```solidity
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

contract MyApp is ZamaEthereumConfig {
    function deposit(IERC7984 token, uint64 amount) external {
        // Caller must have called token.setOperator(this, deadline) first
        euint64 encAmount = FHE.asEuint64(amount);
        FHE.allowThis(encAmount);
        FHE.allow(encAmount, address(token));  // token needs ACL on the handle
        token.confidentialTransferFrom(msg.sender, address(this), encAmount);
    }

    function payout(IERC7984 token, address to, uint64 amount) external {
        euint64 encAmount = FHE.asEuint64(amount);
        FHE.allowThis(encAmount);
        FHE.allow(encAmount, address(token));
        token.confidentialTransfer(to, encAmount);
    }
}
```

## User Flow (frontend)

```typescript
// One-time: authorize the consumer contract as an operator
await token.connect(user).setOperator(consumerAddr, deadline);

// Then deposits, payouts, etc. flow through encrypted balances
await consumer.connect(user).deposit(tokenAddr, amount);
```

## What's Encrypted vs. Public

| Data | Visibility |
|---|---|
| Balance handles (per address) | Public ciphertext |
| Balance plaintext | Encrypted — only holder + ACL'd parties decrypt |
| Transfer events | Public, with encrypted amount handles |
| `setOperator` events | Public (boolean grant) |
| `name`, `symbol`, `totalSupply` | Public per ERC-7984 standard |

**`totalSupply` IS public.** ERC-7984 exposes the cumulative minted amount as plaintext. If your use case requires hidden total supply, you need a different design (encrypted total + selective decryption for compliance).

## Wrapping an Existing ERC-20

OpenZeppelin ships `ERC7984ERC20Wrapper` — bridges a regular ERC-20 (e.g., USDC) into a confidential token:

```solidity
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";

contract ConfidentialUSDC is ZamaEthereumConfig, ERC7984ERC20Wrapper {
    constructor(IERC20 underlying) ERC7984ERC20Wrapper(underlying, "Confidential USDC", "cUSDC", "") {}
}
```

Users `wrap` plaintext USDC into encrypted cUSDC. `unwrap` reverses the process. Wrap/unwrap actions are public; balance dynamics inside cUSDC are private.

## When to use ERC-7984

- Auction deposits / payments (VeilBid uses it as the bid token leg)
- Privacy-preserving payroll
- Dark-pool DEX settlement
- Confidential lending positions
- Any flow where transaction frequency must be public but amounts must not

## When NOT to use ERC-7984

- Public token sales / liquid markets (price discovery requires public balances)
- Audit-required flows where public total supply isn't enough — the token standard exposes a public `totalSupply`; per-holder amounts are private
- Cross-chain bridges (no canonical bridge for encrypted state in 2026)
