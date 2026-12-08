/**
 * The "currently coding" line (#404): the Worker's answer first, github-data.json when the Worker
 * fails or names the portfolio itself, hidden when there is nothing, and everything escaped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { githubAPI } from '../../modules/github-api.js';
import { currentlyWidget } from '../../modules/currently.js';

const NOW = new Date('2026-12-08T12:00:00Z');

const workerAnswers = body =>
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, json: async () => body }))
    );

const push = (repo, message, minutesAgo = 5) => ({
    type: 'PushEvent',
    repo: { name: repo },
    created_at: new Date(NOW.getTime() - minutesAgo * 60000).toISOString(),
    payload: { ref: 'refs/heads/feat/x', commits: [{ message }] },
});

describe('currently coding', () => {
    let slot;
    const text = () => slot.textContent.replace(/\s+/g, ' ').trim();

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        document.body.innerHTML = '<div id="currently-coding"></div>';
        slot = document.getElementById('currently-coding');
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("draws the Worker's answer: verb, repository, message, branch and time", async () => {
        workerAnswers({
            type: 'push',
            repo: 'and3rn3t/fastlane',
            repoName: 'fastlane',
            repoUrl: 'https://github.com/and3rn3t/fastlane',
            message: 'fix the dice',
            branch: 'main',
            pushedAt: new Date(NOW.getTime() - 3 * 3600000).toISOString(),
        });
        await currentlyWidget.init();
        expect(text()).toContain('Currently pushing to fastlane');
        expect(text()).toContain('"fix the dice"');
        expect(text()).toContain('main');
        expect(text()).toContain('3h ago');
        expect(slot.querySelector('a.currently-repo').getAttribute('href')).toBe(
            'https://github.com/and3rn3t/fastlane'
        );
        expect(slot.hidden).toBe(false);
    });

    it('escapes what it draws', async () => {
        workerAnswers({
            type: 'pr',
            repo: 'and3rn3t/x',
            repoName: '<img src=x onerror=alert(1)>',
            repoUrl: 'https://github.com/and3rn3t/x"onmouseover="alert(1)',
            message: '<script>alert(1)</script>',
            branch: 'b',
            pushedAt: null,
        });
        await currentlyWidget.init();
        expect(slot.querySelector('img, script')).toBeNull();
        expect(slot.querySelector('a').getAttribute('onmouseover')).toBeNull();
        expect(text()).toContain('<script>alert(1)</script>');
        // a branch is shown for a push only
        expect(slot.querySelector('.currently-branch')).toBeNull();
    });

    it('falls back to github-data.json when the Worker fails', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new Error('offline');
            })
        );
        vi.spyOn(githubAPI, 'loadCachedGitHubData').mockResolvedValue({
            events: [push('and3rn3t/health', 'add the fall alert')],
        });
        await currentlyWidget.init();
        expect(text()).toContain('Currently pushing to health');
        expect(text()).toContain('feat/x');
        expect(text()).toContain('5m ago');
    });

    it('skips the portfolio itself in the Worker answer and uses the fallback', async () => {
        workerAnswers({ type: 'push', repo: 'and3rn3t/and3rn3t', repoName: 'and3rn3t' });
        vi.spyOn(githubAPI, 'loadCachedGitHubData').mockResolvedValue({
            events: [push('and3rn3t/cats', 'new breed')],
        });
        await currentlyWidget.init();
        expect(text()).toContain('cats');
        expect(text()).not.toContain('and3rn3t ');
    });

    it('hides the slot when there is nothing to show', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({ ok: false }))
        );
        vi.spyOn(githubAPI, 'loadCachedGitHubData').mockRejectedValue(new Error('no file'));
        await currentlyWidget.init();
        expect(slot.hidden).toBe(true);
        expect(slot.innerHTML).toBe('');
    });

    it('does nothing without its slot', async () => {
        document.body.innerHTML = '';
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        await currentlyWidget.init();
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('says how long ago in words a person reads at a glance', () => {
        const ago = minutes => currentlyWidget._relTime(new Date(NOW.getTime() - minutes * 60000));
        expect(ago(1)).toBe('just now');
        expect(ago(45)).toBe('45m ago');
        expect(ago(60 * 5)).toBe('5h ago');
        expect(ago(60 * 24 * 3)).toBe('3d ago');
        expect(ago(60 * 24 * 30)).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);
    });
});
