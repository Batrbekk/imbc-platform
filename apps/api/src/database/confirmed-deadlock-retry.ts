import { sqlState } from './lock-waits.js';
import { transactionWasRolledBack } from './transaction.js';

/** Only for callbacks whose effects all belong to the rolled-back transaction. */
export async function retryConfirmedDeadlock<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (sqlState(error) !== '40P01' || !transactionWasRolledBack(error)) throw error;
    // One fresh transaction rechecks the actor, graph and CAS; its failure is returned unchanged.
    return run();
  }
}
