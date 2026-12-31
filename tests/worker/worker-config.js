/**
 * The Worker's settings as `cf` reads them: worker/cloudflare.config.ts, evaluated for production
 * or for a pull request's Preview. Reading the real object, not the file's text, means a test sees
 * what is deployed.
 */
import config from '../../worker/cloudflare.config.ts';

/** @param {{ isPreview?: boolean, mode?: string }} [ctx] */
export const workerConfig = async ({ isPreview = false, mode = 'production' } = {}) => {
    const value = typeof config === 'function' ? await config({ isPreview, mode }) : await config;
    return value.worker;
};
