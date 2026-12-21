use serde::{Deserialize, Serialize};

/// Clasificación de modalidad verificada en el cuerpo del aviso.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerifiedModality {
    RealRemote,
    FakeRemote,
    Hybrid,
    Onsite,
    Unclear,
}

impl VerifiedModality {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::RealRemote => "real_remote",
            Self::FakeRemote => "fake_remote",
            Self::Hybrid => "hybrid",
            Self::Onsite => "onsite",
            Self::Unclear => "unclear",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "real_remote" => Some(Self::RealRemote),
            "fake_remote" => Some(Self::FakeRemote),
            "hybrid" | "hibrido" | "híbrido" => Some(Self::Hybrid),
            "onsite" | "presencial" => Some(Self::Onsite),
            "unclear" | "unknown" | "indefinido" => Some(Self::Unclear),
            _ => None,
        }
    }

    pub fn badge(self) -> &'static str {
        match self {
            Self::RealRemote => "Remoto real",
            Self::FakeRemote => "Falso remoto",
            Self::Hybrid => "Híbrido",
            Self::Onsite => "Presencial",
            Self::Unclear => "Sin claridad",
        }
    }

    pub fn is_remote(self) -> bool {
        matches!(self, Self::RealRemote)
    }
}

/// Toggle estricto de modalidad de la pestaña de búsqueda.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ModalityFilter {
    RemoteOnly,
    Hybrid,
    Onsite,
    #[default]
    All,
}

impl ModalityFilter {
    pub const ALL: [ModalityFilter; 4] = [
        ModalityFilter::RemoteOnly,
        ModalityFilter::Hybrid,
        ModalityFilter::Onsite,
        ModalityFilter::All,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::RemoteOnly => "Solo remoto real",
            Self::Hybrid => "Híbrido",
            Self::Onsite => "Presencial",
            Self::All => "Todas",
        }
    }

    pub fn matches(self, verified: VerifiedModality) -> bool {
        match self {
            Self::RemoteOnly => verified == VerifiedModality::RealRemote,
            Self::Hybrid => verified == VerifiedModality::Hybrid,
            Self::Onsite => verified == VerifiedModality::Onsite,
            Self::All => true,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::RemoteOnly => "remote_only",
            Self::Hybrid => "hybrid",
            Self::Onsite => "onsite",
            Self::All => "all",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s.trim() {
            "remote_only" => Self::RemoteOnly,
            "hybrid" => Self::Hybrid,
            "onsite" => Self::Onsite,
            _ => Self::All,
        }
    }
}

/// Estado del aviso manejado por el usuario.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    #[default]
    New,
    Saved,
    Applied,
    Ignored,
}

impl JobStatus {
    pub const ALL: [JobStatus; 4] = [
        JobStatus::New,
        JobStatus::Saved,
        JobStatus::Applied,
        JobStatus::Ignored,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Saved => "saved",
            Self::Applied => "applied",
            Self::Ignored => "ignored",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s.trim() {
            "saved" => Self::Saved,
            "applied" => Self::Applied,
            "ignored" => Self::Ignored,
            _ => Self::New,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::New => "Nueva",
            Self::Saved => "Guardada",
            Self::Applied => "Postulada",
            Self::Ignored => "Ignorada",
        }
    }
}

/// Filtros de la pestaña 1.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchFilters {
    /// Roles / palabras clave que se buscan en cada portal (una búsqueda por término).
    pub keywords: Vec<String>,
    /// Si no está vacío, el aviso debe contener al menos uno de estos términos.
    pub include_terms: Vec<String>,
    /// Si el aviso contiene alguno de estos términos (título o descripción), se descarta.
    pub exclude_terms: Vec<String>,
    /// Empresas descartadas (coincidencia por nombre normalizado).
    pub blacklist_companies: Vec<String>,
    /// Sueldo mínimo mensual en CLP (opcional).
    pub min_salary: Option<u64>,
    /// Comuna / ciudad / región (opcional).
    pub location: Option<String>,
    /// Toggle estricto de modalidad.
    pub modality: ModalityFilter,
    /// Ids de portales activos.
    pub portals: Vec<String>,
    /// Tope de resultados por portal y por keyword.
    pub max_per_portal: usize,
}

impl Default for SearchFilters {
    fn default() -> Self {
        Self {
            keywords: vec!["programador".to_string()],
            include_terms: Vec::new(),
            exclude_terms: Vec::new(),
            blacklist_companies: Vec::new(),
            min_salary: None,
            location: None,
            modality: ModalityFilter::All,
            portals: Vec::new(),
            max_per_portal: 12,
        }
    }
}

impl SearchFilters {
    /// Parsea listas separadas por salto de línea o coma.
    pub fn split_terms(raw: &str) -> Vec<String> {
        raw.split(['\n', ',', ';'])
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect()
    }
}

/// Oferta tal como la entrega un conector de portal (aún sin evaluar).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ScrapedJob {
    pub source: String,
    pub external_id: String,
    pub url: String,
    pub title: String,
    pub company: String,
    pub location: String,
    pub portal_modality: Option<String>,
    pub salary_raw: Option<String>,
    pub description: String,
    pub published_at: Option<String>,
}

/// Consulta que recibe cada `JobScraper`.
#[derive(Debug, Clone, Default)]
pub struct SearchQuery {
    /// Términos de búsqueda (roles / keywords).
    pub keywords: Vec<String>,
    pub location: Option<String>,
    /// Tope de avisos a devolver por término de búsqueda.
    pub max_results: usize,
}

impl SearchQuery {
    pub fn from_filters(filters: &SearchFilters) -> Self {
        Self {
            keywords: filters
                .keywords
                .iter()
                .map(|k| k.trim().to_string())
                .filter(|k| !k.is_empty())
                .collect(),
            location: filters.location.clone().filter(|l| !l.trim().is_empty()),
            max_results: filters.max_per_portal.max(1),
        }
    }
}

/// Respuesta JSON esperada del evaluador IA.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiEvaluation {
    pub verified_modality: VerifiedModality,
    #[serde(default)]
    pub remote_evidence: String,
    /// Requisito de residencia / zona horaria detectado (ej. "Residir en Chile", "UTC-3").
    #[serde(default)]
    pub remote_scope: String,
    #[serde(default)]
    pub match_score: i64,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub pros: Vec<String>,
    #[serde(default)]
    pub gaps: Vec<String>,
    #[serde(default)]
    pub missing_keywords: Vec<String>,
    #[serde(default)]
    pub draft_message: String,
}

/// Fila completa de `jobs`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: i64,
    pub source: String,
    pub external_id: String,
    pub url: String,
    pub title: String,
    pub company: String,
    pub location: String,
    pub portal_modality: Option<String>,
    pub verified_modality: Option<VerifiedModality>,
    pub remote_evidence: Option<String>,
    pub remote_notes: Option<String>,
    pub salary_raw: Option<String>,
    pub description: String,
    pub published_at: Option<String>,
    pub scraped_at: String,
    pub match_score: Option<i64>,
    pub ai_summary: Option<String>,
    pub ai_pros: Vec<String>,
    pub ai_gaps: Vec<String>,
    pub draft_message: Option<String>,
    pub llm_model_used: Option<String>,
    pub status: JobStatus,
    pub eval_status: String,
    pub eval_error: Option<String>,
    pub also_seen_on: Vec<String>,
}

impl Job {
    pub fn is_evaluated(&self) -> bool {
        self.eval_status == "evaluated"
    }
}

/// Perfil de CV guardado en `cv_profiles`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CvProfile {
    pub id: i64,
    pub name: String,
    pub file_path: String,
    pub format: String,
    pub extracted_text: String,
    pub updated_at: String,
}

/// Registro de `tailored_cvs`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TailoredCv {
    pub id: i64,
    pub job_id: i64,
    pub base_cv_id: i64,
    pub diff_json: String,
    pub output_path: String,
    pub created_at: String,
}
