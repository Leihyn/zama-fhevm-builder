/**
 * Canonical Hardhat fhEVM test skeleton.
 *
 * Run with: npx hardhat test
 *
 * The @fhevm/hardhat-plugin provides a synchronous mock of the FHE coprocessor — tests
 * run in CI without a real network call. Always also smoke-test on Sepolia before
 * declaring done; the mock is more forgiving on ACL than live fhEVM.
 */

import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin/types";

describe("ConfidentialContract", function () {
  let contract: any;
  let owner: any;
  let alice: any;
  let bob: any;

  beforeEach(async function () {
    [owner, alice, bob] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("ConfidentialContract");
    contract = await Factory.deploy();
    await contract.waitForDeployment();
  });

  describe("Submission and self-decryption", function () {
    it("user submits an encrypted value and can decrypt it", async function () {
      const contractAddr = await contract.getAddress();
      const PLAINTEXT = 1234n;

      // Encrypt as alice
      const enc = await fhevm.createEncryptedInput(contractAddr, alice.address);
      enc.add64(PLAINTEXT);
      const encrypted = await enc.encrypt();

      await contract
        .connect(alice)
        .submitValue(encrypted.handles[0], encrypted.inputProof);

      // Alice decrypts her own value
      const handle = await contract.connect(alice).getMyValue();
      const plaintext = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        handle,
        contractAddr,
        alice
      );
      expect(plaintext).to.equal(PLAINTEXT);
    });
  });

  describe("ACL boundaries", function () {
    it("bob cannot decrypt alice's encrypted value", async function () {
      const contractAddr = await contract.getAddress();

      const enc = await fhevm.createEncryptedInput(contractAddr, alice.address);
      enc.add64(5000n);
      const encrypted = await enc.encrypt();
      await contract
        .connect(alice)
        .submitValue(encrypted.handles[0], encrypted.inputProof);

      // Bob asks for alice's handle (he can read the storage handle but has no ACL)
      const aliceHandle = await contract.connect(alice).getMyValue();

      // Decryption with bob should fail at the gateway
      await expect(
        fhevm.userDecryptEuint(FhevmType.euint64, aliceHandle, contractAddr, bob)
      ).to.be.rejected;
    });

    it("alice can grant bob decryption access", async function () {
      const contractAddr = await contract.getAddress();

      const enc = await fhevm.createEncryptedInput(contractAddr, alice.address);
      enc.add64(7777n);
      const encrypted = await enc.encrypt();
      await contract
        .connect(alice)
        .submitValue(encrypted.handles[0], encrypted.inputProof);

      // Alice grants bob ACL
      await contract.connect(alice).grantAccess(bob.address);

      // Now bob can decrypt
      const handle = await contract.connect(alice).getMyValue();
      const plaintext = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        handle,
        contractAddr,
        bob
      );
      expect(plaintext).to.equal(7777n);
    });
  });

  describe("Encrypted arithmetic", function () {
    it("incrementBy adds an encrypted amount to existing encrypted value", async function () {
      const contractAddr = await contract.getAddress();

      // Initial submit: 100
      let enc = await fhevm.createEncryptedInput(contractAddr, alice.address);
      enc.add64(100n);
      let encrypted = await enc.encrypt();
      await contract
        .connect(alice)
        .submitValue(encrypted.handles[0], encrypted.inputProof);

      // Increment by 250
      enc = await fhevm.createEncryptedInput(contractAddr, alice.address);
      enc.add64(250n);
      encrypted = await enc.encrypt();
      await contract
        .connect(alice)
        .incrementBy(encrypted.handles[0], encrypted.inputProof);

      // Verify the sum
      const handle = await contract.connect(alice).getMyValue();
      const result = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        handle,
        contractAddr,
        alice
      );
      expect(result).to.equal(350n);
    });
  });

  describe("Multi-user isolation", function () {
    it("alice and bob see only their own encrypted values", async function () {
      const contractAddr = await contract.getAddress();

      // Alice submits 100
      let enc = await fhevm.createEncryptedInput(contractAddr, alice.address);
      enc.add64(100n);
      let e = await enc.encrypt();
      await contract.connect(alice).submitValue(e.handles[0], e.inputProof);

      // Bob submits 9999
      enc = await fhevm.createEncryptedInput(contractAddr, bob.address);
      enc.add64(9999n);
      e = await enc.encrypt();
      await contract.connect(bob).submitValue(e.handles[0], e.inputProof);

      // Each decrypts independently
      const aliceHandle = await contract.connect(alice).getMyValue();
      const aliceVal = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        aliceHandle,
        contractAddr,
        alice
      );
      expect(aliceVal).to.equal(100n);

      const bobHandle = await contract.connect(bob).getMyValue();
      const bobVal = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        bobHandle,
        contractAddr,
        bob
      );
      expect(bobVal).to.equal(9999n);
    });
  });
});
