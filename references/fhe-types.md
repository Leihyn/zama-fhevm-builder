# FHE Encrypted Types — choosing the right one

The Zama FHE solidity library exposes a typed family of encrypted integers. Each width is its own ciphertext shape with its own gas cost. Picking the smallest type that fits your range is the easiest gas optimization in fhEVM.

## Available Types

```solidity
import {
    FHE,
    euint8, euint16, euint32, euint64, euint128, euint256,
    ebool, eaddress,
    externalEuint8, externalEuint16, externalEuint32, externalEuint64, externalEuint128, externalEuint256,
    externalEbool, externalEaddress
} from "@fhevm/solidity/lib/FHE.sol";
```

| Type | Range | Typical use | Gas relative to euint8 |
|---|---|---|---|
| `ebool` | {0, 1} | Flags, votes, conditions | 1× |
| `euint8` | 0–255 | Counters, small enums, percentages | 1× |
| `euint16` | 0–65,535 | Years, basis points (×10000 = 100%) | 1.2× |
| `euint32` | 0–4.29B | Prices in cents up to ~$42M, sequence IDs | 1.5× |
| `euint64` | 0–18.4 quintillion | **Token amounts, balances, prices** — the standard for finance | 2× |
| `euint128` | 0–3.4×10³⁸ | Large monetary values, computational state | 4× |
| `euint256` | 0–1.16×10⁷⁷ | Hash images, very large values | 8×+ |
| `eaddress` | 20 bytes | Encrypted addresses | ~euint160 |

## Type Selection Rules

### Rule: `euint64` is the default for finance

ERC-7984 (the OpenZeppelin confidential token standard) uses `euint64` for balances. If you're moving value, use `euint64` unless you have a specific reason not to.

The 2^64 ceiling (~18.4 quintillion) is enough for any reasonable token amount. With 6 decimals (USDC-style), that's ~18 trillion whole tokens.

```solidity
mapping(address => euint64) balances;       // standard
euint64 fixedDeposit = uint64(maxPrice * sellAmount);  // fits within uint64
```

### Rule: `ebool` over `euint8` for true/false

```solidity
ebool isActive = FHE.eq(state, FHE.asEuint8(1));     // RIGHT
euint8 isActive = FHE.eq(state, FHE.asEuint8(1));    // doesn't compile — eq returns ebool
```

`ebool` is purpose-built for FHE branching primitives (`FHE.select`, `FHE.and`, `FHE.or`, `FHE.not`). Use it for any value that is logically binary.

### Rule: `euint32` for prices in cents up to ~$42M

If you're representing prices in basis points or cents and the max value fits in 32 bits, use `euint32`. Halves the gas of `euint64` for arithmetic-heavy contracts (bonding curves, AMMs in encrypted form).

```solidity
// max price = 9999 cents ($99.99 per share), sellAmount up to 4M shares → ~$400M total
euint32 price;          // fits all reasonable equity prices
```

### Rule: Upcast at the boundary, not in the middle

Operations between different-width types fail to compile. Upcast at the boundary, then operate uniformly.

```solidity
// WRONG
euint32 a = FHE.asEuint32(100);
euint64 b = FHE.asEuint64(200);
euint64 sum = FHE.add(a, b);  // type error

// RIGHT
euint32 a = FHE.asEuint32(100);
euint64 aWide = FHE.asEuint64(a);  // explicit upcast
euint64 b = FHE.asEuint64(200);
euint64 sum = FHE.add(aWide, b);
```

Downcasting is also explicit (`FHE.asEuint32(largerValue)`); it truncates without warning if the value exceeds the smaller type's range.

### Rule: `eaddress` only when you need address-level FHE ops

If you just need to store an encrypted address but never compare or operate on it, `euint160` works. `eaddress` is preferred when you'll do `FHE.eq` between addresses or use `FHE.select(cond, addrA, addrB)`.

```solidity
mapping(uint256 => eaddress) encryptedRecipient;
ebool isMe = FHE.eq(encryptedRecipient[id], FHE.asEaddress(msg.sender));
```

## External Variants — Browser-Encrypted Inputs

For each `euint*` and `ebool` and `eaddress`, there is an `externalEuint*` / `externalEbool` / `externalEaddress` shape. These represent client-encrypted inputs the contract has not yet verified. Convert via `FHE.fromExternal`:

```solidity
function submitBid(externalEuint64 encPrice, bytes calldata proof) external {
    euint64 price = FHE.fromExternal(encPrice, proof);  // verifies ZK proof, returns verified euint64
    // ... operate on `price`
}
```

The `external*` types only exist in function signatures and the immediate `fromExternal` call. After that, you have a normal `euint*`.

## Decimal Conventions

There is no native fixed-point or floating-point in FHE. Choose a decimal convention and stick to it.

```solidity
// Recommended for pricing in cents
// 9890 = $98.90 per unit; downstream multiplies by quantity for the payment amount
uint64 priceInCents = 9890;
euint64 encPrice = FHE.asEuint64(priceInCents);
```

```solidity
// Recommended for token amounts following ERC-20 decimals=6 (USDC convention)
uint64 amount = 1_000_000;  // 1 USDC = 1,000,000 base units
```

Don't mix conventions in one contract. Pick one and document it in a comment near the storage declarations.

## Gas Estimation

For sizing decisions, use these rough costs on live fhEVM (Sepolia, mid-2026):

| Operation | euint8 | euint64 | euint128 |
|---|---|---|---|
| `FHE.asEuint*(plaintext)` | 5k | 5k | 5k |
| `FHE.add` | 30k | 50k | 90k |
| `FHE.gt` / `FHE.lt` / `FHE.eq` | 60k | 80k | 140k |
| `FHE.select(eb, a, b)` | 30k | 50k | 90k |
| `FHE.mul` | 90k | 200k | 500k |
| `FHE.fromExternal` | 100k | 100k | 100k (proof verification dominates) |

These are 100–1000× more expensive than plaintext EVM ops. Plan accordingly: any loop over N encrypted values multiplies all costs by N.
