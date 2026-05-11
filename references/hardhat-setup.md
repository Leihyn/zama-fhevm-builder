# Hardhat Setup — from zero to a working FHEVM test

Step-by-step setup for a fresh fhEVM project. Use this when the developer asks "set up a Hardhat project for fhEVM" or when scaffolding from nothing.

## Prerequisites

- Node.js 18, 20, or 22 (Hardhat 2.x warns on Node 25+; use nvm if you have a newer version)
- npm or yarn
- A terminal in the project directory

## Step 1: project init

```bash
mkdir my-confidential-app
cd my-confidential-app
npm init -y
```

This creates a `package.json`. The `-y` accepts all defaults; you can edit the name and version later.

## Step 2: install dependencies

```bash
# Hardhat + standard plugins
npm install --save-dev \
  hardhat@^2.28.4 \
  @nomicfoundation/hardhat-chai-matchers@^2.1.0 \
  @nomicfoundation/hardhat-ethers@^3.1.3 \
  chai@^4.3.7 \
  ethers@^6.16.0 \
  typescript@^5.9.3 \
  ts-node@^10.9.2

# fhEVM-specific
npm install --save-dev \
  @fhevm/hardhat-plugin@^0.4.2 \
  @fhevm/mock-utils@^0.4.2

# Solidity library (runtime dep, ships with contracts)
npm install @fhevm/solidity@^0.11.1

# (Optional) OpenZeppelin confidential contracts for ERC-7984
npm install @openzeppelin/confidential-contracts@^0.4.0
```

Total install: ~2-3 minutes on broadband.

## Step 3: `hardhat.config.ts`

Drop this in the project root:

```typescript
import { HardhatUserConfig } from "hardhat/config";
import "@fhevm/hardhat-plugin";
import "@nomicfoundation/hardhat-chai-matchers";
import "@nomicfoundation/hardhat-ethers";
import * as dotenv from "dotenv";

dotenv.config();

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.27",
    settings: {
      optimizer: { enabled: true, runs: 800 },
      viaIR: true,                  // mandatory for fhEVM
      evmVersion: "cancun",         // required for transient storage
    },
  },
  networks: {
    hardhat: {
      chainId: 31337,
      accounts: {
        mnemonic: "test test test test test test test test test test test junk",
      },
    },
    sepolia: {
      url: process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com",
      chainId: 11155111,
      accounts: process.env.DEPLOYER_PRIVATE_KEY
        ? [process.env.DEPLOYER_PRIVATE_KEY]
        : [],
    },
  },
};

export default config;
```

Critical settings:
- `viaIR: true` — without it, fhEVM contracts hit "stack too deep" on common patterns
- `evmVersion: "cancun"` — required because `@fhevm/solidity` ^0.11 uses transient storage primitives
- `solidity: "0.8.27"` — minimum version for the current `@fhevm/solidity` library

## Step 4: `tsconfig.json`

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "commonjs",
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "strict": true,
    "skipLibCheck": true,
    "resolveJsonModule": true
  },
  "include": ["./test/**/*.ts", "./scripts/**/*.ts", "./hardhat.config.ts"]
}
```

If you skip this, you'll hit `error TS5109: Option 'moduleResolution' must be set to 'NodeNext'` on first compile. Standard fix.

## Step 5: `.env.example` (and `.env` if deploying)

```
SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
DEPLOYER_PRIVATE_KEY=0x...    # your testnet key only, never mainnet here
ETHERSCAN_API_KEY=...         # optional, for verify
```

Commit `.env.example`, gitignore `.env`. Standard Hardhat hygiene.

## Step 6: directory layout

```
my-confidential-app/
├── contracts/        # .sol files
├── test/             # .ts test files
├── scripts/          # deployment and seed scripts
├── hardhat.config.ts
├── tsconfig.json
├── package.json
├── .env
└── .env.example
```

Create the empty dirs:

```bash
mkdir -p contracts test scripts
```

## Step 7: hello-world confidential contract

`contracts/HelloConfidential.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

contract HelloConfidential is ZamaEthereumConfig {
    mapping(address => euint64) private secrets;

    function store(externalEuint64 enc, bytes calldata proof) external {
        euint64 secret = FHE.fromExternal(enc, proof);
        secrets[msg.sender] = secret;
        FHE.allowThis(secret);
        FHE.allow(secret, msg.sender);
    }

    function getMine() external view returns (euint64) {
        return secrets[msg.sender];
    }
}
```

## Step 8: hello-world test

`test/HelloConfidential.ts`:

```typescript
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin/types";

describe("HelloConfidential", function () {
  it("stores and decrypts a secret", async function () {
    const [user] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("HelloConfidential");
    const contract = await Factory.deploy();
    const contractAddr = await contract.getAddress();

    const enc = await fhevm
      .createEncryptedInput(contractAddr, user.address)
      .add64(42n)
      .encrypt();

    await contract.connect(user).store(enc.handles[0], enc.inputProof);

    const handle = await contract.connect(user).getMine();
    const decrypted = await fhevm.userDecryptEuint(
      FhevmType.euint64,
      handle,
      contractAddr,
      user
    );

    expect(decrypted).to.equal(42n);
  });
});
```

## Step 9: compile + test

```bash
npx hardhat compile       # ~5-10s first time
npx hardhat test          # ~3-5s, should print "1 passing"
```

If both succeed, the project is correctly configured. Move on to writing the actual application.

## Common setup errors and fixes

| Error | Fix |
|---|---|
| `error TS5109: Option 'moduleResolution' must be set to 'NodeNext'` | Add `tsconfig.json` from Step 4 |
| `Stack too deep when compiling` | Confirm `viaIR: true` in hardhat config |
| `Transient storage opcode not supported` | Change `evmVersion` to `"cancun"` |
| `Cannot find module '@fhevm/hardhat-plugin/types'` | Run `npm install @fhevm/hardhat-plugin` (devDep) |
| `Node.js v25 is not supported by Hardhat` | Use `nvm use 20` |
| Test fails on `fhevm.userDecryptEuint`: ACL denied | Contract didn't call `FHE.allow(value, user)` in a write tx before the test reads it |
| `viaIR: true` not enough, still "stack too deep" | Refactor — extract sub-expressions into named variables, or move into helper functions |

## Project commands to remember

```bash
npx hardhat compile           # build contracts
npx hardhat test              # run all tests
npx hardhat test path/to/test # run a specific test
npx hardhat node              # local Hardhat fhEVM node (mock)
npx hardhat run scripts/deploy.ts --network sepolia    # testnet deploy
```

## Optional: gas reporting and verification

```bash
npm install --save-dev hardhat-gas-reporter @nomicfoundation/hardhat-verify
```

Add to hardhat.config.ts:

```typescript
import "hardhat-gas-reporter";
import "@nomicfoundation/hardhat-verify";

const config: HardhatUserConfig = {
  // ...existing config...
  gasReporter: {
    enabled: true,
    currency: "USD",
  },
  etherscan: {
    apiKey: {
      sepolia: process.env.ETHERSCAN_API_KEY || "",
    },
  },
};
```

After deploying, verify:

```bash
npx hardhat verify --network sepolia 0x<deployed-address>
```

This publishes the source code to Etherscan so anyone can read your contract.

## What to skip if you're prototyping

These are nice but not required for first iteration:

- `.env` with real keys (use defaults if testing locally on the Hardhat mock)
- Etherscan verification (can do after the contract is stable)
- Gas reporter (turn on once you start optimizing)
- TypeScript strict mode (relax in `tsconfig.json` if you hit type friction early)

Project skeleton + one passing test = the bar. After that, build the actual application.
