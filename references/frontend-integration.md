# Frontend Integration — encrypting in the browser

The browser is where plaintext lives. Once it's encrypted via TFHE WASM and submitted, it never reappears as plaintext anywhere else. This file is the reference for getting the browser-side correct.

## Required SDK

```bash
npm install @zama-fhe/relayer-sdk
```

The SDK ships in three flavors:
- `@zama-fhe/relayer-sdk/web` — for browser bundlers (Vite, webpack, Next.js)
- `@zama-fhe/relayer-sdk/node` — for Node scripts (Hardhat tasks, CLI tools)
- `@zama-fhe/relayer-sdk/bundle` — pre-bundled UMD; use only if you can't run a bundler

## CORS Headers — required for TFHE WASM

The TFHE WebAssembly module uses `SharedArrayBuffer` for performance. Browsers only allow `SharedArrayBuffer` in cross-origin-isolated contexts. Without these headers, `createInstance` throws an opaque "createInstance failed" error.

### Vite + Vercel

Add `vercel.json`:

```json
{
  "framework": "vite",
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Cross-Origin-Opener-Policy", "value": "same-origin" },
        { "key": "Cross-Origin-Embedder-Policy", "value": "require-corp" }
      ]
    }
  ]
}
```

For local Vite dev server, also configure `vite.config.js`:

```javascript
export default {
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
};
```

### Next.js

`next.config.js`:

```javascript
module.exports = {
  async headers() {
    return [{
      source: '/(.*)',
      headers: [
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
      ],
    }];
  },
};
```

### Express / custom server

```javascript
app.use((req, res, next) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  next();
});
```

## Initialization Pattern (React)

```typescript
import { useState, useEffect } from "react";
import { createInstance, SepoliaConfig, FhevmInstance } from "@zama-fhe/relayer-sdk/web";

export function useFhevm(rpcUrl: string) {
  const [instance, setInstance] = useState<FhevmInstance | null>(null);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    createInstance({ ...SepoliaConfig, network: rpcUrl })
      .then(inst => { if (!cancelled) setInstance(inst); })
      .catch(err => { if (!cancelled) setError(err); });
    return () => { cancelled = true; };
  }, [rpcUrl]);

  return { fhevm: instance, error, ready: instance !== null };
}
```

In the component:

```jsx
function App() {
  const { fhevm, ready, error } = useFhevm("https://ethereum-sepolia-rpc.publicnode.com");

  if (error) return <div>FHE init failed: {error.message}</div>;
  if (!ready) return <div>Loading FHE… (5–15s on first load)</div>;

  return <BiddingUI fhevm={fhevm} />;
}
```

**Initialize at app boot, not on user action.** TFHE WASM is ~1MB and the FHE public-key fetch is a network roundtrip. Lazy-loading on click adds 5–15s of dead UI time per encrypted action.

## Encryption + Submission

```typescript
async function submitBid(
  contract: ethers.Contract,
  fhevm: FhevmInstance,
  signer: ethers.Signer,
  auctionId: bigint,
  priceCents: bigint
) {
  const contractAddr = await contract.getAddress();
  const userAddr = await signer.getAddress();

  // Retry envelope — relayer can be flaky
  let encrypted;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const enc = fhevm.createEncryptedInput(contractAddr, userAddr);
      enc.add64(priceCents);
      encrypted = await enc.encrypt();
      break;
    } catch (e) {
      if (attempt === 5) throw new Error(`Relayer failed after 5 attempts: ${e}`);
      await new Promise(r => setTimeout(r, attempt * 3000));
    }
  }

  const tx = await contract.connect(signer).submitBid(
    auctionId,
    encrypted.handles[0],
    encrypted.inputProof,
    { gasLimit: 5_000_000 }
  );
  return tx.wait();
}
```

## Decryption Patterns from the Frontend

### Public decryption

```typescript
const handle = await contract.getSettlementPrice(auctionId);
const clearingPrice = await fhevm.publicDecryptEuint64(handle, contractAddr);
console.log(`Clearing: $${Number(clearingPrice) / 100}`);
```

No signature required. Handle must have been `makePubliclyDecryptable` on-chain.

### User self-decryption (requires EIP-712 signature)

```typescript
import { FhevmType } from "@zama-fhe/relayer-sdk/web";

const handle = await contract.getMyBalance();
// userDecrypt requires the signer to sign a permit; the SDK wraps the EIP-712 dance
const balance = await fhevm.userDecryptEuint64(
  FhevmType.euint64,
  handle,
  contractAddr,
  signer  // ethers.Signer or compatible
);
```

The user is prompted to sign once per decryption (or per session, depending on SDK config). Cache decrypted values in component state to avoid re-prompting.

## ethers Integration Notes

Pass values to the contract as the SDK returns them:
- `handles[i]` is `bytes32` — Solidity's `externalEuint*` accepts it directly
- `inputProof` is `Uint8Array` — pass as is; ethers serializes to `bytes calldata`

Do not wrap or transform — the SDK output is already ABI-shaped.

## MetaMask + Sepolia Tips

```typescript
async function ensureSepolia(provider: ethers.BrowserProvider) {
  const network = await provider.getNetwork();
  const SEPOLIA = 11155111n;
  if (network.chainId !== SEPOLIA) {
    await provider.send("wallet_switchEthereumChain", [{ chainId: "0xaa36a7" }]);
  }
}
```

Always check chainId. Users on the wrong network get opaque errors when they try to encrypt — the contract address resolves but ACL is wrong.

## Failure Recovery

Common errors and what they mean:

| Error | Likely cause | Fix |
|---|---|---|
| `createInstance failed` | CORS headers missing | Add COOP/COEP per the deployment section above |
| `Relayer failed after N attempts` | Relayer down or rate-limited | Check status.zama.org; if down, postpone |
| `cannot decode handle` | Submitting handle to wrong contract | Verify `contractAddr` matches the contract being called |
| `ACL denied` on userDecrypt | Missing `FHE.allow(value, user)` in a write tx | Add the grant in the write function |
| `Invalid input proof` | Proof reused or stale (>1 tx) | Re-encrypt; proofs are single-use |

## Performance Reality Check

The first encryption call after `createInstance` is slow (~3-5s on a fast machine). Subsequent calls are ~500ms-1s. Set user expectations:

```jsx
<button disabled={!ready || submitting}>
  {!ready ? "Loading FHE…" : submitting ? "Encrypting…" : "Submit Bid"}
</button>
```

If your UX requires multiple bids, batch them: collect all values in a single `createEncryptedInput`, call `encrypt()` once, submit one tx with multiple handles.

## Don't Re-Roll the Crypto

Do not import `tfhe-rs` or any sibling FHE library directly in the frontend. The relayer-sdk handles WASM loading, key fetching, proof generation, and ACL semantics. Bypassing it means re-implementing the proof flow — easy to get wrong, breaks compatibility with the on-chain `FHE.fromExternal` verifier.
