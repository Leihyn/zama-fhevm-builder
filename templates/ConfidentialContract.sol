// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, ebool, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title ConfidentialContract — canonical starting point for fhEVM contracts
///
/// REPLACE THIS NATSPEC with a 3-line description: what the contract does, who calls it,
/// and what's confidential about it. Follow with sections for game-theoretic mitigations
/// or trust assumptions if relevant.
///
/// Inherits ZamaEthereumConfig — wires the Zama FHE coprocessor address. Required.
contract ConfidentialContract is ZamaEthereumConfig {

    // =========== Storage ===========
    // ALL encrypted state goes through euint*/ebool/eaddress types.
    // Every write to these MUST be followed by FHE.allowThis(value) or the next read fails.

    mapping(address => euint64) private encryptedValues;

    // =========== Events ===========
    // Events emit handles, not plaintext. Plaintext belongs only inside the user's browser
    // or inside the FHE coprocessor.

    event ValueSubmitted(address indexed user);
    event ValueUpdated(address indexed user);

    // =========== User-Facing Writes ===========

    /// @notice Submit an encrypted value
    /// @dev Bytes calldata for proof — never bytes memory (saves ~3k gas, see anti-patterns § 11)
    function submitValue(externalEuint64 encValue, bytes calldata proof) external {
        // 1. Convert external (browser) handle to internal euint64 — verifies ZK proof
        euint64 value = FHE.fromExternal(encValue, proof);

        // 2. (Optional) Range check on the encrypted value — clamp invalid inputs to a safe default
        //    Example: clamp values above some max to zero
        //    ebool inRange = FHE.le(value, FHE.asEuint64(MAX_VALUE));
        //    value = FHE.select(inRange, value, FHE.asEuint64(0));

        // 3. Persist to storage
        encryptedValues[msg.sender] = value;

        // 4. Grant ACL — MANDATORY pair: contract must operate, user must decrypt
        FHE.allowThis(value);
        FHE.allow(value, msg.sender);

        emit ValueSubmitted(msg.sender);
    }

    /// @notice Increment the user's encrypted value by an encrypted amount
    function incrementBy(externalEuint64 encAmount, bytes calldata proof) external {
        euint64 amount = FHE.fromExternal(encAmount, proof);
        euint64 current = encryptedValues[msg.sender];

        // FHE arithmetic — wraps modulo 2^64 on overflow (no native overflow check)
        euint64 next = FHE.add(current, amount);

        // CRITICAL: every storage write needs allowThis on the new handle
        encryptedValues[msg.sender] = next;
        FHE.allowThis(next);
        FHE.allow(next, msg.sender);

        emit ValueUpdated(msg.sender);
    }

    // =========== Reads ===========

    /// @notice Returns the user's encrypted value handle
    /// @dev Caller must already have ACL — granted by the most recent write that touched their value
    function getMyValue() external view returns (euint64) {
        return encryptedValues[msg.sender];
    }

    // =========== Compliance / Selective Disclosure (optional) ===========

    /// @notice Grant a third party (regulator, auditor, recipient) decryption access to a user's value
    /// @dev Only the value owner can grant access to their own data
    function grantAccess(address grantee) external {
        euint64 value = encryptedValues[msg.sender];
        FHE.allow(value, grantee);
    }

    // =========== Public Settlement Values (use sparingly) ===========

    /// @notice Example: a publicly-decryptable result after a final event
    /// @dev makePubliclyDecryptable is IRREVERSIBLE — only call on final settlement values
    // function publishResult(uint256 someId) external {
    //     require(stateIs[someId] == State.Final, "not final");
    //     FHE.makePubliclyDecryptable(results[someId]);
    // }
}

// =========== Required hardhat.config.ts settings ===========
//
// solidity: {
//   version: "0.8.27",
//   settings: {
//     optimizer: { enabled: true, runs: 800 },
//     viaIR: true,            // mandatory — without it, FHE handle stacks hit "stack too deep"
//     evmVersion: "cancun",
//   }
// }
//
// =========== Required dependencies ===========
//
// "@fhevm/solidity": "^0.11.1"
// "@fhevm/hardhat-plugin": "^0.4.2"     (devDep)
// "@zama-fhe/relayer-sdk": "^0.4.1"     (devDep, used by deploy/seed scripts)
//
// For confidential token settlement leg:
// "@openzeppelin/confidential-contracts": "^0.4.0"
