/**
 * Byte ranges for the post readings (#456). Workers Static Assets answers a `Range` request with
 * the whole file as 200 and no Accept-Ranges, and Safari will not play audio from a server that
 * does not serve ranges. So /audio/* runs the Worker first (RUN_WORKER_FIRST in cloudflare.config.ts),
 * which fetches the file from ASSETS and answers a single range itself as 206.
 *
 * One range only (`bytes=a-b`, `bytes=a-`, `bytes=-n`): that is what media players send. Several
 * ranges get the whole file as 200, which RFC 9110 allows.
 */

/** Paths answered here. */
export const isRangedPath = pathname => pathname.startsWith('/audio/');

/**
 * The single byte range a `Range` header asks for, in a file of `size` bytes.
 * @param {string | null} header
 * @param {number} size
 * @returns {{ start: number, end: number } | 'unsatisfiable' | null} null: serve the whole file
 */
export function parseRange(header, size) {
    if (!header) return null;
    const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!match) return null;
    const [, first, last] = match;
    if (first === '' && last === '') return 'unsatisfiable';
    if (first === '') {
        // The last n bytes; a suffix longer than the file is the whole file
        const length = Number(last);
        if (length === 0) return 'unsatisfiable';
        return { start: Math.max(0, size - length), end: size - 1 };
    }
    const start = Number(first);
    const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
    if (start >= size || end < start) return 'unsatisfiable';
    return { start, end };
}

/**
 * The asset for `request`, as a 206 when it asks for one range, else as ASSETS answers it, with
 * Accept-Ranges either way.
 * @param {Request} request
 * @param {{ fetch: (request: Request) => Promise<Response> }} assets - env.ASSETS
 * @returns {Promise<Response>}
 */
export async function serveRanged(request, assets) {
    // ASSETS ignores Range anyway; ask for the whole file plainly
    const headers = new Headers(request.headers);
    headers.delete('Range');
    const full = await assets.fetch(new Request(request.url, { method: request.method, headers }));
    if (full.status !== 200) return full;

    const range = request.method === 'GET' ? request.headers.get('Range') : null;
    if (!range) {
        const response = new Response(full.body, full);
        response.headers.set('Accept-Ranges', 'bytes');
        return response;
    }

    // The size from the asset's own header, so the file is streamed, never held in memory (#483).
    // Without one (not expected from Static Assets) it is read once to measure it
    let size = Number(full.headers.get('Content-Length') ?? Number.NaN);
    let buffered = null;
    if (!Number.isInteger(size) || size < 0) {
        buffered = await full.arrayBuffer();
        size = buffered.byteLength;
    }
    const wanted = parseRange(range, size);
    if (wanted === 'unsatisfiable') {
        if (!buffered) await full.body?.cancel();
        return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' },
        });
    }
    const out = new Headers(full.headers);
    out.set('Accept-Ranges', 'bytes');
    if (!wanted) {
        out.set('Content-Length', String(size));
        return new Response(buffered ?? full.body, { status: 200, headers: out });
    }
    const { start, end } = wanted;
    out.set('Content-Range', `bytes ${start}-${end}/${size}`);
    out.set('Content-Length', String(end - start + 1));
    const body = buffered
        ? buffered.slice(start, end + 1)
        : full.body.pipeThrough(byteSlice(start, end));
    return new Response(body, { status: 206, headers: out });
}

/**
 * A stream that passes on only bytes start..end (inclusive) of what goes through it, and stops
 * reading once it has them.
 * @param {number} start
 * @param {number} end
 * @returns {TransformStream<Uint8Array, Uint8Array>}
 */
export function byteSlice(start, end) {
    let offset = 0;
    return new TransformStream({
        transform(chunk, controller) {
            const from = Math.max(start - offset, 0);
            const to = Math.min(end + 1 - offset, chunk.byteLength);
            offset += chunk.byteLength;
            if (to > from) controller.enqueue(chunk.subarray(from, to));
            if (offset > end) controller.terminate();
        },
    });
}
