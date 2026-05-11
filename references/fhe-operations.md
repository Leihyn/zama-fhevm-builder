# FHE Operations — the primitive surface

Every operation the contract performs on encrypted data uses one of these primitives. There is no implicit promotion, no operator overloading, no native arithmetic on `euint*` — every op is an explicit `FHE.<op>` call.

## Arithmetic

```solidity
FHE.add(a, b)      // wraps modulo 2^width — does NOT saturate or revert on overflow
FHE.sub(a, b)      // wraps modulo 2^width — underflow returns 2^width - n, not zero
FHE.mul(a, b)      // expensive; overflow wraps
FHE.div(a, plaintextDivisor)  // divisor MUST be plaintext on most versions
FHE.rem(a, plaintextDivisor)  // remainder; same plaintext-divisor restriction
FHE.neg(a)         // two's complement
```

**Critical:** there is **no division-by-encrypted-value** in baseline fhEVM. Divisor must be plaintext (`uint64`, not `euint64`). If you need to divide by a runtime encrypted value, you'll need an oracle decryption pattern.

**Overflow behavior:** `FHE.add(MAX, FHE.asEuint64(1))` returns 0, not a revert. There is no encrypted-overflow guard. Range-check inputs at submit time:

```solidity
ebool inRange = FHE.le(price, FHE.asEuint64(maxPrice));
euint64 valid = FHE.select(inRange, price, FHE.asEuint64(0));
```

## Comparison (returns `ebool`)

```solidity
FHE.eq(a, b)       // equality
FHE.ne(a, b)       // inequality
FHE.gt(a, b)       // a > b
FHE.ge(a, b)       // a >= b
FHE.lt(a, b)       // a < b
FHE.le(a, b)       // a <= b
```

All comparison ops require both operands to be the same width. Upcast first if needed.

## Logical (`ebool` operands)

```solidity
FHE.and(eb1, eb2)
FHE.or(eb1, eb2)
FHE.xor(eb1, eb2)
FHE.not(eb1)
```

These compose for first-match patterns, masks, and conditional gating. See `references/anti-patterns.md` § 8 for the canonical first-match exclusion idiom.

## Bitwise (on `euint*`)

```solidity
FHE.and(a, b)      // bitwise AND on euint
FHE.or(a, b)       // bitwise OR
FHE.xor(a, b)      // bitwise XOR
FHE.shl(a, plaintextN)   // shift left; shift count must be plaintext
FHE.shr(a, plaintextN)   // shift right
FHE.rotl(a, plaintextN)  // rotate left
FHE.rotr(a, plaintextN)  // rotate right
```

Note `FHE.and`, `FHE.or`, `FHE.xor` are overloaded — they work on both `ebool` and `euint*`. Solidity dispatches by argument types.

## Conditional Selection (the conditional-without-decryption primitive)

```solidity
FHE.select(condition_ebool, ifTrue_euint, ifFalse_euint)
```

This is the only correct way to do conditional logic on encrypted data. **Never decrypt to branch.** `FHE.select` returns one of the two operands without revealing which.

```solidity
// Tournament max: keep the larger of two encrypted values
ebool isHigher = FHE.gt(price, bestPrice);
bestPrice = FHE.select(isHigher, price, bestPrice);
FHE.allowThis(bestPrice);
```

`FHE.select` works for any `euint*` width and `eaddress`. Both branches must be the same type.

## Conversion / Casting

### Plaintext → encrypted (creates a new ciphertext)

```solidity
euint8  e8  = FHE.asEuint8(uint8(123));
euint64 e64 = FHE.asEuint64(uint64(value));
ebool   eb  = FHE.asEbool(true);
eaddress ea = FHE.asEaddress(address(0xBEEF));
```

Each call costs ~5k gas. **Cache constants outside loops** (see `anti-patterns.md` § 4).

### External (browser) → internal

```solidity
euint64 verified = FHE.fromExternal(externalHandle, zkProof);
```

The `fromExternal` call verifies the relayer-issued ZK proof. Reverts if the proof is invalid or stale. See `references/input-proofs.md`.

### Width casts (encrypted → encrypted)

```solidity
euint64 wide = FHE.asEuint64(narrow_euint32);   // upcast: zero-extends
euint32 narrow = FHE.asEuint32(wide_euint64);   // downcast: truncates
```

Downcasts truncate silently — if the runtime value exceeds the target type's range, you lose the high bits. Range-check before downcasting.

### `ebool` → `euint*`

```solidity
euint64 asNum = FHE.asEuint64(eb);  // false → 0, true → 1
```

Useful for arithmetic on flags (counting matches, weighted sums of conditions).

## ACL Management (covered in `acl-and-allow.md`)

```solidity
FHE.allowThis(value)
FHE.allow(value, address)
FHE.allowTransient(value, address)
FHE.makePubliclyDecryptable(value)
```

Mandatory after any operation that produces a value persisted in storage or returned to a user.

## Operations That Do NOT Exist

These come up frequently in user requests; flag them and offer alternatives:

- **`FHE.div(a, encryptedB)`** — division by encrypted divisor. Most versions only allow plaintext divisor. Workaround: bound the divisor at input time and use `FHE.select` over a small set of candidate ratios, OR use oracle decryption.
- **`FHE.sqrt(a)`** — no square root primitive. Approximate via Newton-Raphson with bounded iterations, or decrypt and compute off-chain.
- **`FHE.pow(a, b)`** — no exponentiation. Unroll or oracle.
- **`FHE.log(a)`** — no logarithm.
- **Floating point of any kind** — fhEVM is integer-only. Use fixed-point conventions (basis points, cents, micro-units).
- **Encrypted-index array access** — `array[encryptedIndex]` doesn't work. You scan the whole array with `FHE.select` masks. This is O(N) gas per "lookup."

## Composition Cost Cheatsheet

For sizing decisions:

| Pattern | Gas at N=10 | Gas at N=100 | Gas at N=1000 |
|---|---|---|---|
| Sum of N `euint64` | ~500k | ~5M | ~50M (over block limit) |
| Max of N `euint64` (tournament) | ~1.3M | ~13M (over block limit) | infeasible single-tx |
| Find index of value in N-array | ~1.5M | ~15M (over block limit) | infeasible single-tx |

Above ~30 elements you need multi-pass resolution (split across two transactions).
