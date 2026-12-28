import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('scripts/serve-static.py', () => {
    it('starts without looking up the name of the machine', () => {
        // That lookup took 35 s on a Mac whose DNS doesn't answer; Playwright waits 30.
        const script = `
import runpy, socket
def lookup(*_): raise SystemExit('looked up a name')
socket.getfqdn = socket.gethostbyaddr = lookup
module = runpy.run_path('scripts/serve-static.py')
with module['Server'](('::', 0), None) as server:
    print(server.server_name, server.server_port > 0)
`;
        const { stdout, stderr } = spawnSync('python3', ['-c', script], { encoding: 'utf8' });
        expect(stderr).toBe('');
        expect(stdout.trim()).toBe('localhost True');
    });
});
