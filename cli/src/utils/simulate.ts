// SPDX-License-Identifier: MIT
import {
  Account,
  BASE_FEE,
  Contract,
  rpc,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

/** Source account used for read-only simulation when none is given. */
export const NULL_ACCOUNT =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export interface SimulationTarget {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string;
}

export type Simulator = Pick<rpc.Server, "simulateTransaction">;

export function createSimulator(rpcUrl: string): rpc.Server {
  return new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
}

/** Simulate one contract call without signing or submitting anything. */
export async function simulateCall(
  server: Simulator,
  target: SimulationTarget,
  method: string,
  args: xdr.ScVal[] = [],
  source: string = NULL_ACCOUNT,
): Promise<rpc.Api.SimulateTransactionSuccessResponse> {
  const tx = new TransactionBuilder(new Account(source, "0"), {
    fee: BASE_FEE,
    networkPassphrase: target.networkPassphrase,
  })
    .addOperation(new Contract(target.contractId).call(method, ...args))
    .setTimeout(30)
    .build();

  const response = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(response)) {
    throw new Error(`Simulation of ${method} failed: ${response.error}`);
  }
  return response;
}
