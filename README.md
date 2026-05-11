# zama-fhevm-builder

**An AI agent skill that teaches Claude Code, Cursor, Windsurf, and any other agent how to write production-grade confidential smart contracts on Zama's fhEVM.**

Submission for the Zama Developer Program Mainnet Season 2 — Bounty Track.

---

## The Problem

AI coding agents are how developers increasingly write Solidity. But they have no built-in knowledge of FHE — ask Claude Code to "write a confidential auction" and it will hallucinate `TFHE.add(balance, amount)` calls that don't exist, forget to grant `FHE.allowThis` on storage writes, decrypt secret values to branch (defeating the entire privacy model), or chain `FHE.select` calls that blow past block gas limits.

The failures are silent. Tests pass on the mock. The bug surfaces on Sepolia, three transactions later, with an opaque "decryption failed" error. Half a day to debug.

This skill closes that gap.

## What's Inside

A single, self-contained skill package:

```
zama-fhevm-builder/
├── SKILL.md                          # Main agent entry — workflow, decisions, checklists
├── references/                       # Deep references the agent loads on demand
│   ├── fhe-types.md                  # euint8/16/32/64/128/256, ebool, eaddress
│   ├── fhe-operations.md             # Arithmetic, comparison, FHE.select, casting
│   ├── acl-and-allow.md              # The #1 bug source — handled correctly
│   ├── input-proofs.md               # externalEuint → euint via FHE.fromExternal
│   ├── decryption-patterns.md        # Public, user, gateway-async — when to use which
│   ├── frontend-integration.md       # @zama-fhe/relayer-sdk, TFHE WASM, CORS
│   ├── testing.md                    # @fhevm/hardhat-plugin patterns
│   └── anti-patterns.md              # Fifteen footguns with diffs and root-cause notes
├── templates/                        # Canonical starting code
│   ├── ConfidentialContract.sol      # Solidity contract skeleton
│   ├── HardhatTest.ts                # Test file skeleton with all required coverage
│   └── frontend-encrypt.ts           # React hook + helpers
├── examples/                         # Worked end-to-end examples
│   ├── confidential-counter.md       # Minimal — 50 lines
│   ├── sealed-bid-auction.md         # Production pattern — references VeilBid
│   └── confidential-token.md         # ERC-7984 wrapper
└── DEMO.md                           # Video demo script
```

## What This Skill Enforces

Every contract the agent produces ships with:

- **Correct ACL hygiene** — every persisted ciphertext gets `FHE.allowThis`, every user-decryptable value gets `FHE.allow(value, user)`
- **Right encrypted type** — `euint64` for finance, `ebool` for flags, `euint32` for prices in cents under ~$42M (chosen for actual range, not always-bigger-is-safer)
- **No plaintext branching** — conditional logic uses `FHE.select`, never decrypt-then-if
- **Gas-aware composition** — comparisons over N values get split into multi-pass when N > 30
- **Selective disclosure built in** — `FHE.makePubliclyDecryptable` only on FINAL settlement values, never on intermediates
- **ERC-7984 confidential settlement leg** when payments are involved — operator pattern, no leaky `allowance` getter
- **Required dependencies + hardhat config** — `viaIR: true`, `cancun` evm version, correct `@fhevm/solidity` and `@zama-fhe/relayer-sdk` versions
- **Test coverage scaffold** — happy path, ACL boundaries, tie handling, multi-user isolation, every revert path
- **Frontend integration** — TFHE WASM init at app boot (not on click), retry envelope around the relayer, COOP/COEP CORS headers

## Install (Local Use)

Drop the directory into your Claude Code skills folder:

```bash
git clone https://github.com/<your>/zama-fhevm-builder.git
cp -r zama-fhevm-builder ~/.claude/skills/zama-fhevm-builder
```

Or symlink:

```bash
ln -s "$(pwd)/zama-fhevm-builder" ~/.claude/skills/zama-fhevm-builder
```

Claude Code auto-discovers skills in `~/.claude/skills/`. Trigger via:

```
/zama-fhevm-builder
```

Or just describe the task — Claude will match the trigger keywords in `SKILL.md`'s `description` field ("build a confidential X", "fhEVM", "encrypt on-chain", etc.).

## How To Use From Claude Code

Once installed:

```
> Build a confidential salary contract where employers deposit encrypted amounts
> per employee, and each employee can decrypt only their own balance.

[Claude invokes zama-fhevm-builder, asks 3 scope questions, reads relevant references,
produces: contract + Hardhat test + integration guide. Test passes on first run.]
```

The skill ASKS THREE QUESTIONS BEFORE writing a line of Solidity:

1. Contract only, contract + tests, or full stack with frontend?
2. Which `@fhevm/solidity` version?
3. Target chain — Sepolia, mainnet, or local fhEVM mock?

Then it loads the relevant references (always: types, ops, ACL, proofs, decryption, anti-patterns; conditionally: frontend, testing) and follows a 7-step workflow:

1. Architectural decisions (encrypted type, decryption pattern, single/multi-pass, payment leg)
2. Write the contract from `templates/ConfidentialContract.sol`
3. Walk the mandatory ACL checklist (every storage write gets `allowThis`, every user-readable value gets `allow`)
4. Write tests from `templates/HardhatTest.ts`
5. Write frontend hook from `templates/frontend-encrypt.ts` (if requested)
6. Verify: `npx hardhat compile` then `npx hardhat test`
7. Surface known limitations (no `FHE.div` on encrypted divisor, no native overflow check, etc.)

## What This Skill Won't Do

- Generate FHE primitives that don't exist. The full surface is in `references/fhe-operations.md`. Operations like `FHE.div(a, encryptedB)` (encrypted divisor) are flagged with workarounds.
- Promise sync decryption. All decryption is async; the agent will correctly recommend `FHE.select` for in-tx control flow and oracle callbacks for triggered reveal.
- Hide gas profile. FHE operations are 100–1000× more expensive than plaintext EVM ops; the skill surfaces this in the deliverables.
- Write code that depends on the Hardhat fhEVM mock's leniency. The mock auto-grants some ACL the live coprocessor doesn't; the skill always emits explicit `FHE.allowThis` / `FHE.allow` so tests passing on mock will pass on Sepolia.

## Coverage Map (for the Bounty Track judges)

The Zama Season 2 Bounty Track requires coverage of:

| Required area | Where it lives |
|---|---|
| Encrypted types | `references/fhe-types.md` |
| FHE operations | `references/fhe-operations.md` |
| Access control (ACL) | `references/acl-and-allow.md` |
| Input proofs | `references/input-proofs.md` |
| Decryption patterns | `references/decryption-patterns.md` |
| Frontend integration | `references/frontend-integration.md` |
| Testing | `references/testing.md` |
| Common anti-patterns | `references/anti-patterns.md` |

Plus three end-to-end worked examples (counter, auction, token) and three canonical templates (contract, test, frontend hook).

## Provenance

This skill is grounded in production fhEVM code, not paraphrased docs. Every pattern is extracted from VeilBid (https://github.com/Leihyn/cipherpool) — a deployed Sepolia contract using 14 FHE primitives, ERC-7984 settlement, two-pass tournament resolution, and selective regulator decryption. The 27-passing-test suite is the validation surface for the patterns this skill produces.

## License

MIT.
