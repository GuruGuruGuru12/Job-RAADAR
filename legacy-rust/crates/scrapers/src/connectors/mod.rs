//! Conectores por portal. Cada uno implementa `JobScraper` y falla de forma aislada.

pub mod bne;
pub mod chiletrabajos;
pub mod computrabajo;
pub mod empleospublicos;
pub mod getonbrd;
pub mod linkedin;
pub mod playwright;
pub mod trabajando;

pub use playwright::PlaywrightPortal;
