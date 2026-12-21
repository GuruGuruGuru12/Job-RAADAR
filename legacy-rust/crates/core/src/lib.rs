//! Núcleo de `cl-job-radar`: modelos, SQLite, deduplicación, cliente FreeLLMAPI,
//! verificación de ofertas remotas reales, scoring y adaptación de CV.

pub mod cv;
pub mod db;
pub mod dedupe;
pub mod evaluator;
pub mod llm;
pub mod mock;
pub mod models;
pub mod normalize;
pub mod remote;
pub mod scoring;
pub mod serde_util;

pub use models::*;
