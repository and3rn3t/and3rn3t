import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom replaces URL, so build the path with join rather than fileURLToPath(new URL(...))
const root = join(import.meta.dirname, '..', '..');
const read = file => readFileSync(join(root, file), 'utf8');

describe('update-github-data.yml', () => {
    const workflow = read('.github/workflows/update-github-data.yml');

    it('runs the fetch from a script file, not inline Python', () => {
        expect(workflow).toContain('run: python3 scripts/update-github-data.py');
        expect(workflow).not.toContain("python3 - <<'");
        expect(existsSync(join(root, 'scripts/update-github-data.py'))).toBe(true);
    });

    // The data script writes the files the later steps stage and hash.
    it('writes the files the workflow commits', () => {
        const script = read('scripts/update-github-data.py');
        expect(script).toContain("open('github-data.json', 'w'");
        expect(script).toContain("open('README.md', 'w'");
    });

    // pnpm's package cache needs pnpm first, so Node is set up once, after the conditional pnpm.
    it('sets Node up once, for both the OG renderer and the site generator', () => {
        expect(workflow.match(/uses: actions\/setup-node@/g)).toHaveLength(1);
        expect(workflow.indexOf('uses: pnpm/action-setup@')).toBeLessThan(
            workflow.indexOf('uses: actions/setup-node@')
        );
    });

    // The deploy's secrets move into the production environment (#480), which this job does not use,
    // so a repository secret here would go empty and the post audio would silently stop.
    it('reads the Cloudflare account id as a variable, not a secret', () => {
        expect(workflow).toContain('CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}');
        expect(workflow).not.toContain('secrets.CLOUDFLARE_ACCOUNT_ID');
    });

    it('pins every action to a commit SHA', () => {
        const uses = [...workflow.matchAll(/uses: (\S+)/g)].map(match => match[1]);
        expect(uses.length).toBeGreaterThan(0);
        for (const action of uses) expect(action, action).toMatch(/@[0-9a-f]{40}$/);
    });

    // main requires checks, and GitHub starts no workflow for anything GITHUB_TOKEN pushes or opens,
    // so a PR made with it can never turn green (the refresh failed for three days this way).
    describe('the pull request', () => {
        it('is pushed and opened with DATA_REFRESH_TOKEN, never GITHUB_TOKEN', () => {
            const commitStep = workflow.slice(workflow.indexOf('name: Commit GitHub data via PR'));
            expect(commitStep).toContain('GH_TOKEN: ${{ secrets.DATA_REFRESH_TOKEN }}');
            expect(commitStep).toContain('extraheader=AUTHORIZATION: basic $AUTH');
            expect(commitStep).not.toContain('GITHUB_TOKEN');
        });

        // The token can publish to the site; the steps before the last one fetch strangers' pages
        // and run installed packages, so they must never have it (#481)
        it('gives DATA_REFRESH_TOKEN to the last step only, and the checkout keeps no credential', () => {
            expect(workflow).toMatch(
                /uses: actions\/checkout@[^\n]+\n\s+with:\n\s+persist-credentials: false/
            );
            const uses = workflow.match(/secrets\.DATA_REFRESH_TOKEN/g);
            // The "is it set" check, and the push step
            expect(uses).toHaveLength(2);
            const commitStep = workflow.indexOf('name: Commit GitHub data via PR');
            expect(workflow.lastIndexOf('secrets.DATA_REFRESH_TOKEN')).toBeGreaterThan(commitStep);
            expect(
                workflow.indexOf('secrets.DATA_REFRESH_TOKEN', workflow.indexOf('- name: Checkout'))
            ).toBeGreaterThan(commitStep);
        });

        it('runs the required checks: no [skip ci], and merges when they pass', () => {
            expect(workflow).not.toContain('[skip ci]');
            expect(workflow).toContain('gh pr merge "$PR" --auto --merge');
        });

        it('leaves the deploy to deploy-site.yml, which the merge starts', () => {
            // A dispatch here would deploy main before the PR has merged
            expect(workflow).not.toContain('gh workflow run');
            expect(workflow).not.toContain('actions: write');
        });

        it('fails first, in seconds, when the token is missing', () => {
            const first = workflow.indexOf('- name:');
            expect(workflow.slice(first, first + 60)).toContain('Check that the token is set');
            expect(workflow).toContain('::error::DATA_REFRESH_TOKEN is not set');
        });
    });
});

describe('year-review.yml', () => {
    const workflow = read('.github/workflows/year-review.yml');

    it('gives DATA_REFRESH_TOKEN to the last step only (#481)', () => {
        expect(workflow).toMatch(
            /uses: actions\/checkout@[^\n]+\n\s+with:\n\s+persist-credentials: false/
        );
        const lastStep = workflow.indexOf('name: Open a pull request');
        expect(
            workflow.indexOf('secrets.DATA_REFRESH_TOKEN', workflow.indexOf('- name: Checkout'))
        ).toBeGreaterThan(lastStep);
    });
});

describe('deploy-site.yml (#480)', () => {
    const workflow = read('.github/workflows/deploy-site.yml');

    it('gives the Cloudflare token to the steps that use it, not to the whole job', () => {
        const deployJob = workflow.slice(workflow.indexOf('\n  deploy:'));
        const steps = deployJob.indexOf('    steps:');
        expect(deployJob.slice(0, steps)).not.toContain('CLOUDFLARE_API_TOKEN');
        expect(deployJob.slice(0, steps)).toContain('name: production');
        const install = deployJob.slice(
            deployJob.indexOf('- name: Install dependencies'),
            deployJob.indexOf('- name: Deploy')
        );
        expect(install).not.toContain('secrets.');
        expect(
            deployJob.match(/CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/g)
        ).toHaveLength(2);
    });
});
