/**
 * Canonical frontend pattern — initialize fhevm at app boot, encrypt on user action.
 *
 * Drop into a React app. Adapt for Vue / Svelte / vanilla — the SDK is framework-agnostic.
 */

import { useState, useEffect, useCallback } from "react";
import { ethers } from "ethers";
import {
  createInstance,
  SepoliaConfig,
  FhevmInstance,
  FhevmType,
} from "@zama-fhe/relayer-sdk/web";

// =========================================================================
// Hook: initialize the fhEVM instance once per session
// =========================================================================

export function useFhevm(rpcUrl: string) {
  const [instance, setInstance] = useState<FhevmInstance | null>(null);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;

    createInstance({ ...SepoliaConfig, network: rpcUrl })
      .then(inst => {
        if (!cancelled) setInstance(inst);
      })
      .catch(err => {
        if (!cancelled) setError(err);
      });

    return () => {
      cancelled = true;
    };
  }, [rpcUrl]);

  return {
    fhevm: instance,
    error,
    ready: instance !== null,
  };
}

// =========================================================================
// Helper: encrypt a single euint64 with retry envelope
// =========================================================================

export async function encryptEuint64(
  fhevm: FhevmInstance,
  contractAddr: string,
  userAddr: string,
  plaintext: bigint
): Promise<{ handle: string; proof: Uint8Array }> {
  let lastError: any;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const enc = fhevm.createEncryptedInput(contractAddr, userAddr);
      enc.add64(plaintext);
      const { handles, inputProof } = await enc.encrypt();
      return { handle: handles[0], proof: inputProof };
    } catch (e) {
      lastError = e;
      if (attempt === 5) break;
      await new Promise(r => setTimeout(r, attempt * 3000));
    }
  }
  throw new Error(`Relayer failed after 5 attempts: ${lastError}`);
}

// =========================================================================
// Helper: decrypt a public handle
// =========================================================================

export async function decryptPublic(
  fhevm: FhevmInstance,
  contractAddr: string,
  handle: string
): Promise<bigint> {
  return fhevm.publicDecryptEuint(FhevmType.euint64, handle, contractAddr);
}

// =========================================================================
// Helper: decrypt a user-allowed handle (requires EIP-712 signature)
// =========================================================================

export async function decryptUser(
  fhevm: FhevmInstance,
  contractAddr: string,
  handle: string,
  signer: ethers.Signer
): Promise<bigint> {
  return fhevm.userDecryptEuint(FhevmType.euint64, handle, contractAddr, signer);
}

// =========================================================================
// Component example: submit an encrypted value
// =========================================================================

interface SubmitProps {
  contract: ethers.Contract;
  signer: ethers.Signer;
  fhevm: FhevmInstance;
}

export function SubmitEncryptedValue({ contract, signer, fhevm }: SubmitProps) {
  const [value, setValue] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);

  const handleSubmit = useCallback(async () => {
    setSubmitting(true);
    try {
      const contractAddr = await contract.getAddress();
      const userAddr = await signer.getAddress();

      const { handle, proof } = await encryptEuint64(
        fhevm,
        contractAddr,
        userAddr,
        BigInt(value)
      );

      const tx = await contract
        .connect(signer)
        .submitValue(handle, proof, { gasLimit: 5_000_000 });
      const receipt = await tx.wait();
      setTxHash(receipt.hash);
    } catch (e: any) {
      alert(`Submit failed: ${e.message}`);
    } finally {
      setSubmitting(false);
    }
  }, [contract, signer, fhevm, value]);

  return (
    <div>
      <input
        type="number"
        value={value}
        onChange={e => setValue(e.target.value)}
        placeholder="Plaintext value (encrypted client-side)"
      />
      <button disabled={submitting || !value} onClick={handleSubmit}>
        {submitting ? "Encrypting…" : "Submit Confidentially"}
      </button>
      {txHash && <p>Submitted: {txHash}</p>}
    </div>
  );
}

// =========================================================================
// Required deployment headers (Vercel example)
//
// vercel.json:
// {
//   "headers": [{
//     "source": "/(.*)",
//     "headers": [
//       { "key": "Cross-Origin-Opener-Policy", "value": "same-origin" },
//       { "key": "Cross-Origin-Embedder-Policy", "value": "require-corp" }
//     ]
//   }]
// }
// =========================================================================
