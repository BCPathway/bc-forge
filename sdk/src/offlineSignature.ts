// SPDX-License-Identifier: MIT
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';

/**
 * #1629: verifies an offline envelope was signed for the intended network by
 * the expected signer. Never infers a network from bare XDR.
 */
export function verifyOfflineSignature(
  signedEnvelopeXdr: string,
  expectedSigner: string,
  networkPassphrase: string,
): boolean {
  try {
    const tx = TransactionBuilder.fromXDR(signedEnvelopeXdr, networkPassphrase);
    const hash = tx.hash();
    const expectedKey = Keypair.fromPublicKey(expectedSigner);
    return tx.signatures.some((signature) =>
      expectedKey.verify(hash, signature.signature()),
    );
  } catch {
    return false;
  }
}
