import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPublisherDatesFromArticleHtml } from '../server/extraction/publisherDates';
import { fetchAndVerifyIndividualArticle, HttpFetcher, HttpResponseData } from '../server/scrapers/base';
import { DateVerificationStatus } from '../shared/types';

test('12. Publisher page with an explicit online publication date', () => {
  const html = `
    <!doctype html>
    <html>
      <head>
        <meta name="citation_title" content="Test Article" />
        <meta name="citation_online_date" content="2026/12/01" />
      </head>
      <body>
        <header class="article-header">
          <div class="meta-date">Published Online: December 1, 2026</div>
        </header>
      </body>
    </html>
  `;

  const result = extractPublisherDatesFromArticleHtml(
    html,
    'https://jamanetwork.com/journals/jama/fullarticle/123456'
  );

  assert.equal(result.normalizedDate, '2026-12-01');
  assert.equal(result.exactDateText, 'December 1, 2026');
  assert.equal(result.dateLabel, 'Published Online');
  assert.equal(result.hasExplicitTime, false);
  assert.equal(result.publisherTimestampUtc, null);
  assert.equal(result.verificationStatus, DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE);
});

test('13. Publisher page with issue publication date only', () => {
  const html = `
    <!doctype html>
    <html>
      <head>
        <meta name="prism.publicationDate" content="2026-11-15" />
      </head>
      <body>
        <div class="article-meta">Issue Publication Date: November 15, 2026</div>
      </body>
    </html>
  `;

  const result = extractPublisherDatesFromArticleHtml(
    html,
    'https://www.cmaj.ca/content/198/39/E1234'
  );

  assert.equal(result.normalizedDate, '2026-11-15');
  assert.equal(result.issuePublicationDate, '2026-11-15');
  assert.equal(result.verificationStatus, DateVerificationStatus.VERIFIED_ISSUE_DATE_ONLY);
  assert.equal(result.hasExplicitTime, false);
});

test('14. Publisher page with multiple publication dates (prioritizes Online, preserves Issue/Print, never uses Received/Accepted)', () => {
  const html = `
    <!doctype html>
    <html>
      <head>
        <meta name="citation_online_date" content="2026-12-01" />
        <meta name="citation_print_date" content="2027-01-10" />
      </head>
      <body>
        <div class="publication-history">
          <p>Received: August 4, 2026</p>
          <p>Accepted: October 19, 2026</p>
          <p>First Published Online: December 1, 2026</p>
          <p>Issue Date: December 15, 2026</p>
          <p>Print Date: January 10, 2027</p>
        </div>
      </body>
    </html>
  `;

  const result = extractPublisherDatesFromArticleHtml(
    html,
    'https://link.springer.com/article/10.1186/s12916-026-09999-1'
  );

  assert.equal(result.normalizedDate, '2026-12-01');
  assert.equal(result.dateLabel, 'First Published Online');
  assert.equal(result.issuePublicationDate, '2026-12-15');
  assert.equal(result.printPublicationDate, '2027-01-10');
  assert.ok(result.allDates.some((d) => d.kind === 'received' && d.normalizedDate === '2026-08-04'));
  assert.ok(result.allDates.some((d) => d.kind === 'accepted' && d.normalizedDate === '2026-10-19'));
  assert.equal(result.verificationStatus, DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE);
});

test('15. Publisher page with an exact publication time and timezone', () => {
  const html = `
    <!doctype html>
    <html>
      <head>
        <meta property="article:published_time" content="2026-12-01T15:30:00Z" />
      </head>
      <body>
        <header class="article-header">
          <p>Published Online: December 1, 2026, 10:30 AM EST</p>
        </header>
      </body>
    </html>
  `;

  const result = extractPublisherDatesFromArticleHtml(
    html,
    'https://www.bmj.com/content/395/bmj-2026-081234'
  );

  assert.equal(result.normalizedDate, '2026-12-01');
  assert.equal(result.hasExplicitTime, true);
  assert.equal(result.publicationTimezone, 'EST');
  assert.equal(result.publisherTimestampUtc, '2026-12-01T15:30:00.000Z');
  assert.equal(result.verificationStatus, DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE);
});

test('16. Publisher page without any publication date (must return NULL and NOT_AVAILABLE_ON_ARTICLE_PAGE)', () => {
  const html = `
    <!doctype html>
    <html>
      <head><title>Undated Article</title></head>
      <body>
        <article>
          <h1>Clinical Outcomes of Telemedicine Follow-Up</h1>
          <div class="publication-history">
            <p>Received: September 1, 2026</p>
            <p>Accepted: November 10, 2026</p>
          </div>
          <section class="abstract">We evaluated telemedicine follow-up across 4 hospitals.</section>
        </article>
      </body>
    </html>
  `;

  const result = extractPublisherDatesFromArticleHtml(
    html,
    'https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(26)00001-0/fulltext'
  );

  assert.equal(result.normalizedDate, null);
  assert.equal(result.exactDateText, null);
  assert.equal(result.publisherTimestampUtc, null);
  assert.equal(result.hasExplicitTime, false);
  assert.equal(result.verificationStatus, DateVerificationStatus.NOT_AVAILABLE_ON_ARTICLE_PAGE);
});

test('17. Index listing date differs from individual publisher article page date (article page date MUST win)', async () => {
  const mockFetcher: HttpFetcher = {
    async fetchText(url: string): Promise<HttpResponseData> {
      return {
        url,
        finalUrl: url,
        status: 200,
        contentType: 'text/html',
        body: `
          <!doctype html>
          <html>
            <head>
              <meta name="citation_title" content="Comparative Trial Outcomes: A Systematic Review" />
              <meta name="citation_online_date" content="2026-12-01" />
            </head>
            <body>
              <div class="article-header">Published Online: December 1, 2026</div>
              <section class="abstract">
                We systematically searched MEDLINE, Embase, and Cochrane Library with predefined inclusion and exclusion criteria, screened studies, extracted data, assessed risk of bias, and synthesized findings.
              </section>
            </body>
          </html>
        `,
      };
    },
  };

  const verified = await fetchAndVerifyIndividualArticle({
    item: {
      title: 'Comparative Trial Outcomes: A Systematic Review',
      articleUrl: 'https://www.acpjournals.org/doi/10.7326/M26-9999',
      sourceListingUrl: 'https://www.acpjournals.org/latest/aim',
      listingDateText: 'November 28, 2026', // Intentionally different index/listing date
    },
    journalName: 'Annals of Internal Medicine',
    fetcher: mockFetcher,
    fetchOptions: { timeoutMs: 5000, retries: 0, allowLocalInTests: true },
    enableSupplementaryLookup: false,
  });

  // Authoritative individual publisher page date (2026-12-01) must be recorded, NOT listing date (Nov 28, 2026)
  assert.equal(verified.dateVerification.normalizedDate, '2026-12-01');
  assert.equal(verified.dateVerification.exactDateText, 'December 1, 2026');
  assert.equal(verified.dateVerification.verificationStatus, DateVerificationStatus.VERIFIED_FROM_ARTICLE_PAGE);
  assert.equal(verified.listingDateText, 'November 28, 2026');
});
