# Demo Video Script — zama-fhevm-builder (3:00 hard cap)

**Submission:** Zama Season 2 — Bounty Track
**Format:** Screen recording. Voiceover or in-frame narration.
**Goal:** Show an AI agent (Claude Code) building a working confidential contract from a natural-language prompt, with the test passing.

---

## Pre-recording checklist

- [ ] Symlink the skill into Claude Code: `ln -s $(pwd) ~/.claude/skills/zama-fhevm-builder`
- [ ] Fresh project directory with `npm init -y` already done
- [ ] `package.json` pre-populated with `@fhevm/solidity ^0.11.1`, `@fhevm/hardhat-plugin ^0.4.2`, hardhat, chai, ts-node, typescript — but `node_modules` empty (let agent run install)
- [ ] `hardhat.config.ts` empty stub
- [ ] Claude Code running in the project directory; **fresh context** (no prior conversation)
- [ ] Screen recording at 1080p, mic level checked
- [ ] Side-by-side window: terminal on left, Claude Code on right (or alternate via cuts)

## The prompt (copy verbatim into the demo)

> "Build me a confidential salary contract on Zama fhEVM where an employer deposits an encrypted salary amount for each employee, and each employee can decrypt only their own balance. Include a Hardhat test that verifies the encrypted lifecycle. Use @fhevm/solidity 0.11.1."

Why this prompt:
- Concrete, single-paragraph natural language — judges can replay it
- Hits four skill areas: encrypted types, ACL, input proofs, testing
- Short enough that the agent + test loop fits in 3 minutes
- The test passing is the unambiguous success signal

---

## 0:00 – 0:20 | The Problem

**[Show: terminal with `cat ~/.claude/skills/` listing — many skills, no zama one yet]**

> "AI coding agents are how developers write Solidity now. But they have no built-in knowledge of FHE. Ask Claude to write a confidential auction without help, and you'll get `TFHE.add` calls that don't exist, missing `FHE.allowThis` on every storage write, and decrypt-then-branch patterns that defeat the entire privacy model."

**[Show: a screenshot of a hallucinated FHE call — e.g., a Stack Overflow question or a GitHub issue showing the bug pattern]**

> "Three transactions later on Sepolia, you get an opaque 'decryption failed' error. Half a day to debug."

---

## 0:20 – 0:40 | The Skill

**[Do: `ln -s zama-fhevm-builder ~/.claude/skills/zama-fhevm-builder` — show the symlink command]**

**[Show: `ls ~/.claude/skills/zama-fhevm-builder/` — SKILL.md, references/, examples/, templates/]**

> "zama-fhevm-builder is a single skill package. SKILL.md is the entry. Eight references cover the bounty's required areas: encrypted types, operations, ACL, input proofs, decryption patterns, frontend integration, testing, and fifteen anti-patterns. Three templates for contract, test, and frontend. Three worked examples grounded in real production code from VeilBid — a deployed Sepolia contract using 14 FHE primitives."

**[Show: open SKILL.md, scroll briefly through the YAML frontmatter and the 7-step workflow]**

---

## 0:40 – 2:30 | The Agent Build

**[Cut to: Claude Code, fresh context, project directory open]**

**[Do: paste the prompt verbatim]**

> "Watch what happens."

**[Let the agent run. Show:]**
- Skill detection: agent invokes zama-fhevm-builder
- The 3 scope questions (or you provide answers in the prompt — adapt)
- Agent reads references (acl-and-allow, anti-patterns, etc.)
- Agent writes `contracts/ConfidentialSalary.sol`

**[Cut/timelapse where needed — long file generation can be cut down. Keep the speed-up natural.]**

**[Show the generated contract in the editor — point out specific lines:]**

> "Look at this: every storage write is paired with FHE.allowThis. The employee's balance write also calls FHE.allow with msg.sender. No decrypt-then-branch — the conditional uses FHE.select. The relayer-sdk import is on the latest version 0.4.1. This is what production fhEVM code looks like."

**[Cut to: the agent writing the test]**

**[Show key test patterns: createEncryptedInput, userDecryptEuint, ACL boundary check]**

---

## 2:30 – 2:55 | The Test Passes

**[Do: terminal — `npm install` (timelapse if needed), then `npx hardhat compile && npx hardhat test`]**

**[Show: green output, test count]**

> "Compiles clean on first try. All tests pass. The agent never hit a 'stack too deep,' never hit an ACL revert, never tried to decrypt a secret to branch."

**[Show the deliverables: contract, test, integration guide — agent produced a complete, working confidential contract from a single natural-language prompt.]**

> "This is what closing the FHE knowledge gap looks like. zama-fhevm-builder. MIT licensed, drop it in your skills folder, build confidential."

---

## 2:55 – 3:00 | The Outro

**[Final frame: GitHub URL of the skill repo + 'Built for Zama Season 2 Bounty Track']**

---

## Recording tips

- **Pre-warm Claude Code's context.** Open the project, hit Enter on a do-nothing prompt to get the harness loaded. Then cut to the real prompt.
- **The agent's first response is the hook.** If it asks the 3 scope questions, that itself proves the skill is working — show the question prompt clearly.
- **Cuts are fine.** Standard demo videos timelapse the actual code generation. What matters is: prompt in → working code out → test green.
- **Captions:** auto-generate via Whisper or QuickTime. Burn them in.

## If the agent fails

- **"Stack too deep" on compile:** `viaIR: true` was missed in hardhat config. The skill TEMPLATES include it; if the agent skipped, this is a bug in the skill — fix and re-record.
- **Test reverts on userDecrypt:** missing `FHE.allow(value, msg.sender)` in a write path. Same — fix the skill, re-record.
- **Agent doesn't invoke the skill:** trigger keywords in the description didn't match. Add the relevant phrasing to the SKILL.md `description` field.

## Submission package

When uploading:

- 3-min demo video (YouTube unlisted — most reliable embed)
- GitHub link to this repository (must be public for judges to inspect)
- The 1-paragraph natural-language prompt used in the demo (so judges can replay)
- A second, optional prompt that exercises a different shape (auction, voting) — bonus points for showing the skill generalizes
