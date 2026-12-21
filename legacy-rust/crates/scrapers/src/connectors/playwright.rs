//! Conector genérico para portales que requieren navegador real (Playwright).

use crate::error::ScraperError;
use crate::util::{dedupe_by_external_id, effective_keywords};
use crate::worker::run_worker;
use crate::JobScraper;
use cl_job_radar_core::{ScrapedJob, SearchQuery};

pub struct PlaywrightPortal {
    id: &'static str,
    display_name: &'static str,
    group: u8,
    /// Identificador que entiende el worker (`laborum`, `bumeran`, `indeed`).
    worker_portal: &'static str,
}

impl PlaywrightPortal {
    pub fn new(id: &'static str, display_name: &'static str, group: u8, worker_portal: &'static str) -> Self {
        Self {
            id,
            display_name,
            group,
            worker_portal,
        }
    }
}

impl JobScraper for PlaywrightPortal {
    fn id(&self) -> &'static str {
        self.id
    }

    fn display_name(&self) -> &'static str {
        self.display_name
    }

    fn group(&self) -> u8 {
        self.group
    }

    fn needs_browser(&self) -> bool {
        true
    }

    fn search(&self, query: &SearchQuery) -> Result<Vec<ScrapedJob>, ScraperError> {
        let mut jobs: Vec<ScrapedJob> = Vec::new();
        let mut last_error: Option<ScraperError> = None;
        for keyword in effective_keywords(query) {
            match run_worker(self.worker_portal, &keyword, query.max_results.max(1)) {
                Ok(mut batch) => {
                    for job in &mut batch {
                        job.source = self.id.to_string();
                    }
                    jobs.extend(batch);
                }
                Err(e) => {
                    last_error = Some(e);
                }
            }
        }
        let jobs = dedupe_by_external_id(jobs);
        if jobs.is_empty() {
            if let Some(e) = last_error {
                return Err(e);
            }
        }
        Ok(jobs)
    }
}
