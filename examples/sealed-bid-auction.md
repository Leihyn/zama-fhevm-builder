# Example: Sealed-Bid Vickrey Auction (production pattern)

The canonical complex fhEVM example. A two-pass FHE auction that finds the encrypted maximum, excludes the winner, finds the encrypted second price, and settles via ERC-7984 confidential transfers.

The reference implementation is **VeilBid** — a Zama Builder Track project deployed on Sepolia. See `https://github.com/Leihyn/cipherpool` for the full source. This file extracts the fhEVM patterns that any complex confidential-clearing contract reuses.

## What it teaches

- Tournament-style FHE max via `FHE.gt` + `FHE.select`
- First-match exclusion pattern (correct tie handling)
- Two-pass resolution to fit gas limits
- `FHE.makePubliclyDecryptable` for final settlement values
- ERC-7984 operator pattern for confidential payments
- Selective regulator decryption (`FHE.allow` post-trade)
- Multi-bidder ACL discipline

## Key Pattern 1 — Tournament Max

Find the max of N encrypted values without revealing any individual value:

```solidity
// Pass 1: tournament bracket — N-1 comparisons, O(N) gas
function resolvePass1(uint256 auctionId) external {
    Auction storage a = auctions[auctionId];
    Bid[] storage bids = bids[auctionId];

    euint64 bestPrice = bids[0].price;
    for (uint256 i = 1; i < bids.length; i++) {
        ebool isHigher = FHE.gt(bids[i].price, bestPrice);
        bestPrice = FHE.select(isHigher, bids[i].price, bestPrice);
        bestPrice = FHE.allowThis(bestPrice);  // ACL on every iteration
    }

    a.winningBid = bestPrice;
    FHE.allowThis(a.winningBid);
    a.state = AuctionState.ResolvedPass1;
}
```

## Key Pattern 2 — First-Match Exclusion

When excluding the winner from the second tournament, ties must be handled correctly: if two bids equal `bestPrice`, only one should be excluded so the other becomes the second price.

```solidity
// Pass 2: exclusion + second tournament + winner ID
function resolvePass2(uint256 auctionId) external {
    Auction storage a = auctions[auctionId];
    Bid[] storage bids = bids[auctionId];
    uint256 n = bids.length;

    // === Exclude FIRST match of bestPrice via running flag ===
    ebool excluded = FHE.asEbool(false);
    delete adjustedBids[auctionId];
    for (uint256 i = 0; i < n; i++) {
        ebool isMatch = FHE.eq(bids[i].price, a.winningBid);
        ebool shouldExclude = FHE.and(isMatch, FHE.not(excluded));
        excluded = FHE.or(excluded, shouldExclude);

        euint64 adjusted = FHE.select(shouldExclude, FHE.asEuint64(0), bids[i].price);
        FHE.allowThis(adjusted);
        adjustedBids[auctionId].push(adjusted);
    }

    // === Second tournament finds the runner-up = settlement price ===
    euint64 secondPrice = adjustedBids[auctionId][0];
    for (uint256 i = 1; i < n; i++) {
        ebool isHigher = FHE.gt(adjustedBids[auctionId][i], secondPrice);
        secondPrice = FHE.select(isHigher, adjustedBids[auctionId][i], secondPrice);
        secondPrice = FHE.allowThis(secondPrice);
    }

    a.settlementPrice = secondPrice;
    FHE.allowThis(a.settlementPrice);
    FHE.makePubliclyDecryptable(a.settlementPrice);  // settlement price IS public after settlement

    // === Mark winner index via same first-match pattern ===
    ebool foundWinner = FHE.asEbool(false);
    for (uint256 i = 0; i < n; i++) {
        ebool isMatch = FHE.eq(bids[i].price, a.winningBid);
        ebool isWinner = FHE.and(isMatch, FHE.not(foundWinner));
        foundWinner = FHE.or(foundWinner, isWinner);

        winnerFlags[auctionId][i] = isWinner;
        FHE.allowThis(isWinner);
        FHE.makePubliclyDecryptable(isWinner);  // off-chain decrypts to find winner index
    }

    delete adjustedBids[auctionId];  // gas cleanup
    a.state = AuctionState.Resolved;
}
```

The first-match exclusion idiom (`FHE.and(isMatch, FHE.not(running_flag))` + `FHE.or` to update the flag) is reusable for any "first-N" selection in encrypted space.

## Key Pattern 3 — Settlement with Verification

Off-chain decryption can lie. The contract verifies the claimed plaintext against the encrypted state via `FHE.eq`:

```solidity
function settle(
    uint256 auctionId,
    uint256 winnerIndex,
    uint64 claimedSecondPrice
) external {
    Auction storage a = auctions[auctionId];

    // Verify the claimed second price matches the encrypted clearing price
    ebool priceCorrect = FHE.eq(FHE.asEuint64(claimedSecondPrice), a.settlementPrice);
    FHE.allowThis(priceCorrect);
    FHE.makePubliclyDecryptable(priceCorrect);  // anyone can audit the verification

    // Verify the claimed winner's bid matches the winning bid
    ebool winnerCorrect = FHE.eq(bids[auctionId][winnerIndex].price, a.winningBid);
    FHE.allowThis(winnerCorrect);
    FHE.makePubliclyDecryptable(winnerCorrect);

    require(claimedSecondPrice >= a.reservePrice, "below reserve");
    // ... transfer logic with plaintext claimedSecondPrice
}
```

## Key Pattern 4 — Selective Regulator Decryption

Per-trade, post-settlement disclosure. The winner or seller grants the regulator decryption rights:

```solidity
function revealForCompliance(uint256 auctionId, address regulator) external {
    Auction storage a = auctions[auctionId];
    require(
        msg.sender == a.winnerAddress || msg.sender == a.seller,
        "not authorized"
    );

    FHE.allow(a.winningBid, regulator);
    FHE.allow(bids[auctionId][a.winnerIndex].price, regulator);
    FHE.allow(a.settlementPrice, regulator);
}
```

The regulator's later `userDecryptEuint64` call works because their address is now on the ACL for these specific handles. Losing bidders' individual bids stay sealed.

## Key Pattern 5 — ERC-7984 Settlement Leg

Confidential payments via `@openzeppelin/confidential-contracts`:

```solidity
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

function _takeDeposit(IERC7984 token, address from, uint64 amount) internal {
    euint64 encAmount = FHE.asEuint64(amount);
    FHE.allowThis(encAmount);
    FHE.allow(encAmount, address(token));  // token needs ACL on the handle
    token.confidentialTransferFrom(from, address(this), encAmount);
}
```

Bidders authorize once via `token.setOperator(auction, deadline)` — no leaky `allowance(holder, spender)` getter to expose balance information.

## Why Two Passes?

For 5 bidders, single-tx resolution would cost ~1.6M gas — fits, but tight. For 20+ bidders, single-tx would exceed block limit. Splitting into two transactions:

| Pass | Operations | Gas (5 bidders) |
|---|---|---|
| Pass 1 | 4 × `FHE.gt` + 4 × `FHE.select` | 297k |
| Pass 2 | 5 × exclusion + 4 × `FHE.gt` + 4 × `FHE.select` + 5 × `FHE.eq` | 1.29M |

Each pass fits comfortably within 5M gas, leaving headroom up to ~30 bidders before splitting further.

## Gas Profile (live fhEVM, Sepolia)

| Operation | Gas | Paid by |
|---|---|---|
| `submitBid` | ~335k | bidder |
| `resolvePass1` | 297k | anyone (permissionless) |
| `resolvePass2` | 1.29M | anyone |
| `settle` | 477k | seller |
| `revealForCompliance` | 155k | winner/seller |

For a 5-bidder auction: ~3.9M gas total across the lifecycle.

## What to copy

The patterns above are reusable for:
- DAO sealed-bid governance (allocate budget across competing proposals)
- Block-trade RFQ (multiple market-makers submit firm encrypted quotes)
- Lending-protocol liquidation auctions (confidential bids prevent collusion)
- Tokenized RWA primary issuance (treasury auctions, private placements)

The auction mechanism is a primitive; the use case is the wrapper. See VeilBid's `IConfidentialAllocator.sol` for the integration interface.
