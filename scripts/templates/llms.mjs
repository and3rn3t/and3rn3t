/**
 * llms.txt: a plain-text guide to the site for language models and agents (https://llmstxt.org).
 * An H1, a one-paragraph summary, then lists of links with a line about each. Written from the
 * same data as the pages, so it can't drift from them.
 */

import { AUTHOR, PORTFOLIO, SITE } from './chrome.mjs';

/** One line of Markdown text: no line breaks, and no brackets that would end a link label. */
const line = text => String(text).replaceAll(/\s+/g, ' ').trim();
const label = text => line(text).replaceAll('[', '(').replaceAll(']', ')');

const years = ({ startDate, endDate, current }) => {
  if (current) return `${startDate} to present`;
  if (!startDate || startDate === endDate) return endDate;
  return `${startDate} to ${endDate}`;
};

/**
 * Andernet LLC's section: the services with their prices and pages, and how to book. Never the
 * employer (the business pages never name it), and booking finishes on Square.
 * @param {object} view - servicesView()
 */
function renderBusiness(view) {
  const serviceLines = view.services.map(
    service =>
      `- [${label(service.name)}](${SITE}${service.path}): ${line(service.summary)} (${service.price}, ${service.duration})`
  );
  return `## Andernet LLC

${line(view.business.legalName)} is Matt's in-home tech help business in the ${line(view.business.area)}: phones, computers, AI apps and custom software. Prices come from Square, where every visit is booked: [book a visit](${view.business.bookingUrl}), call ${view.business.phoneDisplay} or email ${view.business.email}. The MCP server's \`list_services\`, \`get_service\` and \`find_openings\` tools answer the same questions, with open times.

- [Andernet LLC](${SITE}/): the business home page, the site's front door
- [Services and prices](${SITE}/services/): every service, how visits work, the hours
${serviceLines.join('\n')}
- [${label(view.freeClass.name)}](${SITE}${view.freeClass.path}): ${line(view.freeClass.summary)}
- [Plan a website or app](${SITE}/quote/): a project form with a ballpark price
- [Which AI app is right for me?](${SITE}/ai-apps/): seven AI apps compared in plain words
- [Client agreement](${SITE}/agreement/): the terms every visit follows

`;
}

/**
 * @param {object} args
 * @param {object[]} args.projects - project views that have a page, in display order
 * @param {object[]} args.posts - newest first
 * @param {object[]} args.experience - experience-data.json's `experience`
 * @param {object[]} args.education - experience-data.json's `education`
 * @param {object | null} [args.business] - servicesView(), once the business pages are published
 * @returns {string} the file's contents. It never names an employer: the business section shares the
 *   file, and the employer belongs to the portfolio pages only (#565)
 */
export function renderLlmsTxt({ projects, posts, experience, education, business = null }) {
  const now = experience.find(job => job.current);
  const owner = business
    ? ` and the owner of ${line(business.business.legalName)}, in-home tech help in the ${line(business.business.area)}`
    : '';
  const role = now ? `${line(now.role)}${owner}. ` : '';
  const site = business
    ? "This site is the business's home page and the portfolio"
    : 'This site is the portfolio';

  const projectLines = projects.map(
    view => `- [${label(view.displayName)}](${SITE}${view.pageUrl}): ${line(view.description)}`
  );
  const postLines = posts.map(
    post =>
      `- [${label(post.title)}](${SITE}/posts/${post.slug}/): ${line(post.summary)} (${post.date})`
  );
  const jobLines = experience.map(job => `- ${line(job.role)}, ${years(job)}`);
  const schoolLines = education.map(
    school => `- ${line(school.degree)}, ${line(school.institution)}, ${years(school)}`
  );

  return `# ${AUTHOR}

> ${role}Side projects in health tech, home automation and data tools. ${site}: a write-up of each project, a few technical posts, and a work history.

Every page on this site is also available as Markdown: request it with \`Accept: text/markdown\`.

Work history:

${jobLines.join('\n')}

Education:

${schoolLines.join('\n')}

## Projects

${projectLines.join('\n')}

## Writing

${postLines.join('\n')}

${business ? renderBusiness(business) : ''}## Contact

- [Email](mailto:and3rn3t@icloud.com): the most direct way to get in touch
- [GitHub](https://github.com/and3rn3t): source for every project here
- [LinkedIn](https://linkedin.com/in/and3rn3t)

## Optional

- [Portfolio](${SITE}${PORTFOLIO}): the same content, laid out for people
- [RSS feed](${SITE}/feed.xml): the posts, in full
- [Podcast feed](${SITE}/posts/podcast.xml): generated readings of the posts (text-to-speech, not my voice)
- [Status](${SITE}/status/): live uptime, API speed, Web Vitals and crawler traffic for this site (aggregates only)
- [Changelog](${SITE}/changelog/): what changed on the site, one line per merged pull request ([Atom feed](${SITE}/changelog/feed.xml))
- [Tech radar](${SITE}/radar/): what I build with, read from every public repository's dependency files and ringed by how much it is used now
- [Lab](${SITE}/lab/): opt-in browser experiments, what each needs and what was measured
- [Sitemap](${SITE}/sitemap.xml)
- [Résumé](${SITE}/resume.pdf): PDF
`;
}
