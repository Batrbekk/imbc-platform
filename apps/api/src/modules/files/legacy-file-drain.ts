import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { LegacyFileDrainRequired, type LegacyFileDrain } from './file-storage-reconciliation.js';

const exec = promisify(execFile);
/** Captured immutable Docker IDs, never names which may be rebound to another running process. */
export class DockerLegacyFileDrain implements LegacyFileDrain {
  private readonly ids: readonly string[];
  constructor(ids: readonly string[]) {
    if (!ids.length || ids.some(id => !/^[0-9a-f]{64}$/.test(id)) || new Set(ids).size !== ids.length)
      throw new LegacyFileDrainRequired();
    this.ids = [...ids];
  }
  /** Called by the controlled release tool before prepare/transfer; no provider use from the API. */
  async stopAndDrain(): Promise<void> {
    for (const id of this.ids) {
      await exec('docker', ['update', '--restart=no', id], { timeout: 30_000, maxBuffer: 32_768 });
      await exec('docker', ['stop', '--timeout', '30', id], { timeout: 60_000, maxBuffer: 32_768 });
    }
    await this.assertDrained();
  }
  async assertDrained(): Promise<void> {
    for (const id of this.ids) {
      try {
        const output = await exec('docker', ['inspect', '--format', '{{json .State}}|{{json .HostConfig.RestartPolicy.Name}}', id],
          { timeout: 10_000, maxBuffer: 32_768 });
        const [stateText, restartText] = output.stdout.trim().split('|');
        const state = JSON.parse(stateText!) as { Running?: unknown; Restarting?: unknown; Status?: unknown };
        if (state.Running !== false || state.Restarting !== false || !['exited','dead'].includes(String(state.Status))
          || JSON.parse(restartText!) !== 'no') throw new LegacyFileDrainRequired();
      } catch { throw new LegacyFileDrainRequired(); }
    }
  }
}
