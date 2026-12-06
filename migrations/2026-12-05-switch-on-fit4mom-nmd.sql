-- FIT4MOM North Metro Denver: monthly run into the review queue (runner:
-- fit4mom_nmd, src/fit4mom.js). Already applied directly to D1 BEFORE the merge
-- (new scrape_sources rows for a new runner go in first, so the Run button is
-- there as soon as the code ships). Kept here as the record.
UPDATE scrape_sources
SET mode = 'auto', method = 'html', cadence = 'monthly', confidence = 'review', auto_publish = 0,
    adapter_type = 'scraper', source_key = 'fit4mom_nmd',
    base_url = 'https://nmdenver.fit4mom.com/events',
    notes = 'Monthly. Date comes from each Glofox booking link (book_from epoch); kids/stroller events only. Built without a raw copy of the page: if a run errors, the error quotes the page text.'
WHERE id = 57;
