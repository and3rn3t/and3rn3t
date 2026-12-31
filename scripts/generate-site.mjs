/**
 * Generate the site's pre-rendered content from its data files.
 *
 *   work/index.html          - the portfolio home: project cards, jobs, education, facts, post rows
 *   index.html               - the business home (scripts/templates/business-home.mjs)
 *                              are written between <!-- gen:NAME --> markers, so the page
 *                              reads fine before (or without) JavaScript
 *   projects/<slug>/index.html - one page per curated project: its write-up, at a URL that
 *                              can be shared and indexed (replaces the case-study modal)
 *   posts/<slug>/index.html  - one indexable page per post (own title, description,
 *                              canonical, Open Graph, BlogPosting JSON-LD)
 *   404.html                 - the not-found page, on the same head, nav and footer
 *   feed.xml                 - RSS feed (links and ids point at the post pages)
 *   sitemap.xml              - the "Blog Posts" block (and the business pages once published) is
 *                              rewritten; the rest is left alone
 *   llms.txt                 - the projects, posts and work history as a Markdown link list,
 *                              for language models and agents (https://llmstxt.org)
 *   search-index.json        - every post's and project's words, for the palette's search (#408)
 *
 * Inputs: projects-data.json, experience-data.json, posts-data.json, data/related.json (#417) and, for which repos are
 * starred, github-data.json. Live numbers (stars, last push, stats) are NOT baked in: the
 * service worker's build id hashes every *.html file, so a page that changed daily would
 * evict every visitor's cache daily. The browser fills those in (modules/projects.js).
 *
 * Production serves raw source from GitHub Pages, so the output is committed. CI runs this
 * script and fails if it produces a diff (see quality.yml); the daily data workflow runs it
 * too, because a newly starred repo changes the project list.
 *
 * Usage: pnpm generate:site
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml } from '../modules/utils/html.js';
import { projectPages, projectView, selectProjects } from '../modules/utils/projects.js';
import { renderEducation, renderFacts, renderJobs } from './templates/experience.mjs';
import {
  AUTHOR,
  PORTFOLIO,
  SITE,
  renderDeferredStyles,
  renderHeadBlocks,
  renderYearLink,
} from './templates/chrome.mjs';
import { format } from 'prettier';
import { renderCriticalStyles } from './templates/critical-css.mjs';
import { renderCover } from './templates/cover.mjs';
import { postCardPath } from './og-pages.mjs';
import { renderLlmsTxt } from './templates/llms.mjs';
import { renderNotFoundPage } from './templates/not-found.mjs';
import { renderLabPage } from './templates/lab-page.mjs';
import { renderStatusPage } from './templates/status-page.mjs';
import { renderPostPage } from './templates/post-page.mjs';
import { renderProjectPage, shareImage } from './templates/project-page.mjs';
import { coverFiles, renderProjects, splitProjects } from './templates/projects.mjs';
import { renderPostRows } from './templates/writing.mjs';
import { renderYearPage } from './templates/year-page.mjs';
import { renderChangelogFeed, renderChangelogPage } from './templates/changelog-page.mjs';
import { renderPodcastFeed } from './templates/podcast.mjs';
import { renderRadarPage } from './templates/radar-page.mjs';
import {
  renderClassPage,
  renderServicePage,
  renderServicesPage,
} from './templates/services-page.mjs';
import {
  renderAgreementPage,
  renderAiAppsPage,
  renderQuotePage,
} from './templates/business-pages.mjs';
import { servicesView } from '../modules/utils/services.js';
import { CONTACT_PATH } from '../modules/utils/card.js';
import { renderCardPage, renderContact } from './templates/card-page.mjs';
import { renderBusinessHome } from './templates/business-home.mjs';
import { reviewYears, yearCardPath, yearPath } from './templates/years.mjs';
import { relatedLinks } from './templates/related.mjs';
import { buildSearchIndex } from './search-index.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const { posts } = JSON.parse(readFileSync(join(ROOT, 'posts-data.json'), 'utf8'));
// Newest first, whatever order the data file is in
posts.sort((a, b) => b.date.localeCompare(a.date));

const esc = escapeHtml;

const postUrl = post => `${SITE}/posts/${post.slug}/`;

// ── Related links (data/related.json, written by scripts/related.mjs, #417) ──────────────────
// Every post and project page by key, so a page's related keys become links; no file, no links
const relatedFile = join(ROOT, 'data', 'related.json');
const relatedKeys = existsSync(relatedFile)
  ? JSON.parse(readFileSync(relatedFile, 'utf8')).related
  : {};
const relatedPages = new Map([
  ...posts.map(post => [
    `posts/${post.slug}`,
    { href: `/posts/${post.slug}/`, title: post.title, kind: 'Post', summary: post.summary },
  ]),
  ...projectPages(
    JSON.parse(readFileSync(join(ROOT, 'projects-data.json'), 'utf8')),
    JSON.parse(readFileSync(join(ROOT, 'github-data.json'), 'utf8'))
  ).map(view => [
    `projects/${view.pageSlug}`,
    { href: view.pageUrl, title: view.displayName, kind: 'Project', summary: view.description },
  ]),
]);
const relatedFor = key => relatedLinks(relatedKeys[key], relatedPages);

const rfc822 = dateStr => new Date(`${dateStr}T00:00:00Z`).toUTCString().replace('GMT', '+0000');

// ── posts/<slug>/index.html and posts/podcast.xml ────────────────────────────
// The readings scripts/render-post-audio.mjs has made (#456); a post without one has no player
const audioManifestPath = join(ROOT, 'audio', 'posts', 'manifest.json');
const audioManifest = existsSync(audioManifestPath)
  ? JSON.parse(readFileSync(audioManifestPath, 'utf8'))
  : {};
// The verified Webmentions (#457), copied daily from the Worker by scripts/update-webmentions.mjs
const mentionsPath = join(ROOT, 'data', 'webmentions.json');
const mentionsByTarget = new Map();
for (const mention of existsSync(mentionsPath)
  ? JSON.parse(readFileSync(mentionsPath, 'utf8')).mentions
  : []) {
  mentionsByTarget.set(mention.target, [...(mentionsByTarget.get(mention.target) ?? []), mention]);
}
rmSync(join(ROOT, 'posts'), { recursive: true, force: true });
posts.forEach((post, index) => {
  const dir = join(ROOT, 'posts', post.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'index.html'),
    renderPostPage({
      post,
      newer: posts[index - 1],
      older: posts[index + 1],
      // The post's own card once generate:og has rendered it (scripts/og-pages.mjs)
      image: existsSync(join(ROOT, postCardPath(post.slug)))
        ? `${SITE}${postCardPath(post.slug)}`
        : undefined,
      audio: audioManifest[post.slug],
      mentions: mentionsByTarget.get(postUrl(post)) ?? [],
      related: relatedFor(`posts/${post.slug}`),
    })
  );
  console.log(`  wrote posts/${post.slug}/index.html`);
});
writeFileSync(join(ROOT, 'posts', 'podcast.xml'), renderPodcastFeed(posts, audioManifest));
console.log(
  `  wrote posts/podcast.xml (${posts.filter(p => audioManifest[p.slug]).length} episodes)`
);

// ── 404.html ─────────────────────────────────────────────────────────────────
writeFileSync(join(ROOT, '404.html'), renderNotFoundPage());
console.log('  wrote 404.html');

// ── status/index.html ────────────────────────────────────────────────────────
mkdirSync(join(ROOT, 'status'), { recursive: true });
writeFileSync(join(ROOT, 'status', 'index.html'), renderStatusPage());
console.log('  wrote status/index.html');

// ── lab/index.html ───────────────────────────────────────────────────────────
mkdirSync(join(ROOT, 'lab'), { recursive: true });
writeFileSync(
  join(ROOT, 'lab', 'index.html'),
  renderLabPage(JSON.parse(readFileSync(join(ROOT, 'lab-data.json'), 'utf8')).experiments)
);
console.log('  wrote lab/index.html');

// ── changelog/index.html and changelog/feed.xml (data/changelog.json, #451) ─────────────────
{
  const file = join(ROOT, 'data', 'changelog.json');
  const { entries } = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { entries: [] };
  mkdirSync(join(ROOT, 'changelog'), { recursive: true });
  writeFileSync(join(ROOT, 'changelog', 'index.html'), renderChangelogPage(entries));
  writeFileSync(join(ROOT, 'changelog', 'feed.xml'), renderChangelogFeed(entries));
  console.log(`  wrote changelog/ (${entries.length} entries)`);
}

// ── radar/index.html (data/radar.json, #454) ─────────────────────────────────────────────────
{
  const file = join(ROOT, 'data', 'radar.json');
  const radar = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { asOf: '1970-01-01', repositories: 0, blips: [] };
  mkdirSync(join(ROOT, 'radar'), { recursive: true });
  writeFileSync(join(ROOT, 'radar', 'index.html'), renderRadarPage(radar));
  console.log(`  wrote radar/ (${radar.blips.length} entries)`);
}

// ── services/ (data/services.json from Square, services-data.json written here) ─────────────
const readRoot = file => JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
const businessView = servicesView(readRoot('data/services.json'), readRoot('services-data.json'));
{
  const read = readRoot;
  const view = businessView;
  const dir = join(ROOT, 'services');
  // Start clean, so a service that left Square leaves no page behind
  rmSync(dir, { recursive: true, force: true });
  const write = (path, html) => {
    mkdirSync(join(ROOT, path), { recursive: true });
    writeFileSync(join(ROOT, path, 'index.html'), html);
  };
  write('services', renderServicesPage(view));
  write(view.freeClass.path, renderClassPage(view));
  for (const service of view.services) write(service.path, renderServicePage(view, service));
  console.log(`  wrote services/ (${view.services.length} services and the free class)`);
  if (view.unwritten.length)
    console.warn(`  services with no write-up: ${view.unwritten.join(', ')}`);
  if (view.unsold.length)
    console.warn(`  write-ups Square no longer sells: ${view.unsold.join(', ')}`);

  // The quote form, the AI app guide and the client agreement (business-data.json). Each folder
  // holds one page; agreement/ also keeps the printable copy, so nothing is cleared first.
  const pages = read('business-data.json');
  write('quote', renderQuotePage(view, pages.quote));
  write('ai-apps', renderAiAppsPage(view, pages.aiApps));
  write('agreement', renderAgreementPage(view, pages.agreement));
  console.log('  wrote quote/, ai-apps/ and agreement/');

  // The business card's page, and the contact its "Save my number" button hands to the phone
  const { card } = read('services-data.json');
  write('card', renderCardPage(view, card, read('data/services.json').location.hours));
  const photo = readFileSync(join(ROOT, 'icons', 'icon-192x192.png')).toString('base64');
  writeFileSync(join(ROOT, CONTACT_PATH), renderContact(view, card, photo));
  console.log('  wrote card/');

  // The business home, at the root (#565 step 5). The portfolio's old anchors are sent on to
  // /work/: its sections, what its own links point at (/#projects and the like), and the contact
  // form's /#message-sent, less any id the business home uses itself.
  const ids = html => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]));
  const homeCopy = read('services-data.json').home;
  const homeIds = ids(renderBusinessHome(view, homeCopy));
  const portfolio = readFileSync(join(ROOT, 'work', 'index.html'), 'utf8');
  const sections = [...portfolio.matchAll(/<section[^>]*\sid="([^"]+)"/g)].map(match => match[1]);
  const linked = [...portfolio.matchAll(/href="#([a-z][a-z0-9-]*)"/g)].map(match => match[1]);
  const anchors = [...new Set([...sections, ...linked, 'message-sent'])]
    .filter(id => id !== 'main' && !homeIds.has(id))
    .sort();
  writeFileSync(join(ROOT, 'index.html'), renderBusinessHome(view, homeCopy, anchors));
  console.log(
    `  wrote index.html (the business home; ${anchors.length} portfolio anchors sent to /work/)`
  );
}

// ── feed.xml ─────────────────────────────────────────────────────────────────
const feedItems = posts
  .map(
    post => `    <item>
      <title>${esc(post.title)}</title>
      <link>${postUrl(post)}</link>
      <guid isPermaLink="false">${SITE}/posts/${post.slug}</guid>
      <pubDate>${rfc822(post.date)}</pubDate>
      <description>${esc(post.summary)}</description>
${(post.tags ?? []).map(t => `      <category>${esc(t)}</category>`).join('\n')}
      <content:encoded><![CDATA[
        ${post.content.replaceAll(']]>', ']]]]><![CDATA[>')}
      ]]></content:encoded>
    </item>
`
  )
  .join('\n');

writeFileSync(
  join(ROOT, 'feed.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${AUTHOR} — Writing</title>
    <link>${SITE}${PORTFOLIO}#writing</link>
    <description>Technical posts on health tech, IoT, data engineering, and whatever else captures my attention.</description>
    <language>en-us</language>
    <lastBuildDate>${rfc822(posts[0].date)}</lastBuildDate>
    <managingEditor>and3rn3t@icloud.com (${AUTHOR})</managingEditor>
    <webMaster>and3rn3t@icloud.com (${AUTHOR})</webMaster>
    <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>
    <image>
      <url>${SITE}/icons/icon-192x192.png</url>
      <title>${AUTHOR}</title>
      <link>${SITE}</link>
    </image>

${feedItems}  </channel>
</rss>
`
);
console.log('  wrote feed.xml');

// ── sitemap.xml (only the "Blog Posts" block) ───────────────────────────────
const sitemapPath = join(ROOT, 'sitemap.xml');
const sitemap = readFileSync(sitemapPath, 'utf8');
const start = '  <!-- Blog Posts -->\n';
const end = '  <!-- End of the generated pages -->';
const from = sitemap.indexOf(start);
const to = sitemap.indexOf(end);
if (from === -1 || to === -1 || to < from) {
  throw new Error('sitemap.xml is missing the "Blog Posts" / "End of the generated pages" markers');
}
const urls = posts
  .map(
    post => `  <url>
    <loc>${postUrl(post)}</loc>
    <lastmod>${post.date}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.8</priority>
  </url>
`
  )
  .join('\n');
// The business pages, once they are announced (published in services-data.json, #565)
const businessPaths = businessView.published
  ? [
      '/services/',
      ...businessView.services.map(service => service.path),
      businessView.freeClass.path,
      '/quote/',
      '/ai-apps/',
      '/agreement/',
    ]
  : [];
const businessUrls = businessPaths
  .map(
    path => `  <url>
    <loc>${SITE}${path}</loc>
    <changefreq>weekly</changefreq>
    <priority>${path === '/services/' ? '0.9' : '0.7'}</priority>
  </url>
`
  )
  .join('\n');
const businessBlock = businessUrls ? `\n  <!-- Business Pages -->\n${businessUrls}` : '';
writeFileSync(
  sitemapPath,
  `${sitemap.slice(0, from)}${start}${urls}${businessBlock}\n${sitemap.slice(to)}`
);
console.log('  wrote sitemap.xml');

// ── index.html (pre-rendered sections) ───────────────────────────────────────
const readJson = file => JSON.parse(readFileSync(join(ROOT, file), 'utf8'));

/**
 * Replace what sits between `<!-- gen:NAME -->` and `<!-- /gen:NAME -->`, keeping the markers
 * (and their indentation) so the next run finds them again.
 */
function fillBlock(html, name, content) {
  const open = `<!-- gen:${name} -->`;
  const close = `<!-- /gen:${name} -->`;
  const from = html.indexOf(open);
  const to = html.indexOf(close);
  if (from === -1 || to === -1 || to < from) {
    throw new Error(`work/index.html is missing the ${open} / ${close} markers`);
  }
  const indent = html.slice(html.lastIndexOf('\n', from) + 1, from);
  // An empty block keeps its two markers on adjacent lines, the way Prettier leaves them
  const body = content ? `${indent}${content}\n` : '';
  return `${html.slice(0, from)}${open}\n${body}${indent}${close}${html.slice(to + close.length)}`;
}

const projectsData = readJson('projects-data.json');
const experienceData = readJson('experience-data.json');
const githubData = readJson('github-data.json');

const views = selectProjects(
  projectsData,
  githubData.repositories,
  githubData.selfStarredRepoNames
).map(({ repo, metadata }) => projectView(repo, metadata));
const { lead, cards, more, counts } = renderProjects(views);

// ── projects/<slug>/index.html (every curated project with a write-up) ───────────────────────
// In pager order (projectPages): the home page's projects first, then the rest of the curated file
const pageViews = projectPages(projectsData, githubData);

const slugs = pageViews.map(view => view.pageSlug);
if (new Set(slugs).size !== slugs.length) {
  throw new Error(`Two projects share a page slug: ${slugs.join(', ')}`);
}

rmSync(join(ROOT, 'projects'), { recursive: true, force: true });
pageViews.forEach((view, index) => {
  const dir = join(ROOT, 'projects', view.pageSlug);
  mkdirSync(dir, { recursive: true });
  const image = shareImage(view, path => existsSync(join(ROOT, path)));
  writeFileSync(
    join(dir, 'index.html'),
    renderProjectPage({
      view,
      prev: pageViews[index - 1] ?? null,
      next: pageViews[index + 1] ?? null,
      image,
      related: relatedFor(`projects/${view.pageSlug}`),
    })
  );
});
console.log(`  wrote ${pageViews.length} project pages`);

// ── year/<yyyy>/index.html (one per data/years/<yyyy>.json, #448) ─────────────────────────────
const years = reviewYears(ROOT);
{
  const projectPagePaths = new Map(pageViews.map(view => [view.slug.toLowerCase(), view.pageUrl]));
  rmSync(join(ROOT, 'year'), { recursive: true, force: true });
  for (const year of years) {
    const review = JSON.parse(readFileSync(join(ROOT, 'data', 'years', `${year}.json`), 'utf8'));
    const dir = join(ROOT, 'year', String(year));
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'index.html'),
      renderYearPage({
        review,
        projectPages: projectPagePaths,
        years,
        // The year's own card once generate:og has rendered it
        image: existsSync(join(ROOT, yearCardPath(year)))
          ? `${SITE}${yearCardPath(year)}`
          : undefined,
      })
    );
  }
  console.log(`  wrote ${years.length} year pages`);
}

// The sitemap's "Project Pages" block, with the year pages after it
{
  const sitemap = readFileSync(join(ROOT, 'sitemap.xml'), 'utf8');
  const from = sitemap.indexOf('  <!-- Project Pages -->\n');
  const to = sitemap.indexOf('  <!-- Blog Posts -->');
  if (from === -1 || to === -1 || to < from) {
    throw new Error('sitemap.xml is missing the "Project Pages" / "Blog Posts" markers');
  }
  const entries = pageViews
    .map(
      view => `  <url>
    <loc>${SITE}${view.pageUrl}</loc>
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>
  </url>
`
    )
    .join('\n');
  const yearEntries = years
    .map(
      year => `  <url>
    <loc>${SITE}${yearPath(year)}</loc>
    <changefreq>yearly</changefreq>
    <priority>0.6</priority>
  </url>
`
    )
    .join('\n');
  const heading = '  <!-- Project Pages -->\n';
  const yearBlock = years.length ? `  <!-- Year in Review -->\n${yearEntries}\n` : '';
  writeFileSync(
    join(ROOT, 'sitemap.xml'),
    `${sitemap.slice(0, from)}${heading}${entries}\n${yearBlock}${sitemap.slice(to)}`
  );
}

// ── search-index.json (the palette's full-content search, #408) ───────────────────────────────
{
  const { entries } = buildSearchIndex({ posts, projects: projectsData.projects });
  writeFileSync(join(ROOT, 'search-index.json'), `${JSON.stringify({ entries })}\n`);
  console.log(`  wrote search-index.json (${entries.length} entries)`);
}

// ── llms.txt (the site, described for language models) ───────────────────────────────────────
writeFileSync(
  join(ROOT, 'llms.txt'),
  renderLlmsTxt({
    projects: pageViews,
    posts,
    experience: experienceData.experience,
    education: experienceData.education,
    // The business section waits for the switch, like the sitemap (published in services-data.json)
    business: businessView.published ? businessView : null,
  })
);
console.log('  wrote llms.txt');

// The portfolio's home, at /work/ since the business home took / (#565)
const indexPath = join(ROOT, 'work', 'index.html');
let index = readFileSync(indexPath, 'utf8');
index = fillBlock(index, 'head', renderHeadBlocks());
const transitionSource = readFileSync(join(ROOT, 'modules/page-transitions.js'), 'utf8');
if (/<\/script/i.test(transitionSource)) {
  throw new Error('page-transitions.js cannot contain a closing script tag when inlined');
}
const transitionScript = await format(transitionSource, {
  parser: 'babel',
  singleQuote: true,
  tabWidth: 2,
  printWidth: 94,
  trailingComma: 'es5',
  arrowParens: 'avoid',
});
index = fillBlock(
  index,
  'transitions',
  `<script>\n${transitionScript.trimEnd().replaceAll(/^(?=.)/gm, '      ')}\n    </script>`
);
index = fillBlock(
  index,
  'deferred-styles',
  `${await renderCriticalStyles(['core', 'home'])}
    ${renderDeferredStyles(['/styles/core.css', '/styles/home.css', '/styles/contact.css', '/styles/dialogs.css'], 2)}`
);
index = fillBlock(index, 'lead', lead);
index = fillBlock(index, 'projects', cards);
index = fillBlock(index, 'more', more);
index = fillBlock(index, 'facts', renderFacts(experienceData.experience));
index = fillBlock(index, 'experience', renderJobs(experienceData.experience));
index = fillBlock(index, 'education', renderEducation(experienceData.education));
index = fillBlock(index, 'writing', renderPostRows(posts));
index = fillBlock(index, 'year', renderYearLink(years));
writeFileSync(indexPath, index);
console.log(
  `  wrote work/index.html (${counts.lead} lead, ${counts.cards} cards, ${counts.more} in the list, ` +
    `${posts.length} posts)`
);

// ── images/projects/<name>-cover-*.svg (every card without a screenshot; see coverFiles) ───────
const coverDir = join(ROOT, 'images', 'projects');
mkdirSync(coverDir, { recursive: true });
const covers = new Set();
for (const { file, name, scheme } of coverFiles(splitProjects(views).grid, pageViews)) {
  writeFileSync(join(coverDir, file), renderCover(name, scheme));
  covers.add(file);
}
// A project that gained a screenshot, or is no longer a card, no longer needs its cover
for (const file of readdirSync(coverDir)) {
  if (/-cover-(light|dark)\.svg$/.test(file) && !covers.has(file)) rmSync(join(coverDir, file));
}
console.log(`  wrote ${covers.size} cover images`);
