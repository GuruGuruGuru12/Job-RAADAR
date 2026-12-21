//! Verificación de "ofertas remotas reales": heurísticas deterministas sobre el texto
//! del aviso + conciliación con la clasificación de la IA y validación de evidencia literal.

use crate::models::{AiEvaluation, VerifiedModality};
use crate::normalize::{find_sentence_with, literal_contains, normalize_text, truncate_chars};
use regex::Regex;
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeuristicVerdict {
    pub modality: VerifiedModality,
    /// Fragmento literal del aviso que respalda la clasificación (si existe).
    pub evidence: Option<String>,
    /// Requisitos de residencia / zona horaria detectados en el texto (informativo).
    pub notes: Option<String>,
    /// Regla que decidió la clasificación (para logs y depuración).
    pub rule: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedOutcome {
    pub modality: VerifiedModality,
    pub evidence: Option<String>,
    pub notes: Option<String>,
    /// `true` si la clasificación final proviene de la IA con evidencia válida.
    pub from_ai: bool,
    /// Aviso cuando la evidencia de la IA no se pudo verificar y se usó la heurística.
    pub warning: Option<String>,
}

const HYBRID_PHRASES: &[&str] = &[
    "modalidad hibrida",
    "modelo hibrido",
    "esquema hibrido",
    "trabajo hibrido",
    "presencial y remoto",
    "remoto y presencial",
    "teletrabajo parcial",
    "remoto parcial",
    "hibrido",
    "hibrida",
];

const ONSITE_PHRASES: &[&str] = &[
    "100 presencial",
    "totalmente presencial",
    "full presencial",
    "trabajo presencial",
    "modalidad presencial",
    "debe asistir",
    "asistir a oficina",
    "asistir a la oficina",
    "presencial en",
    "en oficina",
    "desde la oficina",
    "on site",
    "onsite",
    "presencial",
];

const REMOTE_PHRASES: &[&str] = &[
    "100 remoto",
    "100 remota",
    "100 teletrabajo",
    "totalmente remoto",
    "full remoto",
    "fully remote",
    "full remote",
    "100 remote",
    "trabajo remoto",
    "modalidad remota",
    "modalidad remoto",
    "remoto desde",
    "teletrabajo",
    "home office",
    "work from home",
    "a distancia",
    "remoto",
    "remota",
    "remote",
];

/// Frases de requisito de residencia / zona horaria / país.
const SCOPE_MARKERS: &[&str] = &[
    "residir",
    "residente",
    "vivir en",
    "radicar",
    "zona horaria",
    "huso horario",
    "timezone",
    "utc",
    "gmt",
    "latam",
    "latinoamerica",
    "worldwide",
    "anywhere",
    "solo chile",
    "solo desde chile",
    "exclusivamente en chile",
    "pais de residencia",
];

fn hybrid_days_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b(\d|uno|dos|tres|cuatro|cinco)\s+d[ií]as?\b[^.\n]{0,40}\b(oficina|presencial(?:es)?)\b").unwrap()
    })
}

/// Busca la primera frase (en orden de la lista) que aparezca en el texto normalizado
/// y devuelve la oración literal original que la contiene.
fn first_evidence(description: &str, phrases: &[&'static str]) -> Option<(String, &'static str)> {
    let desc_norm = normalize_text(description);
    if desc_norm.is_empty() {
        return None;
    }
    for phrase in phrases {
        let p = normalize_text(phrase);
        if p.is_empty() {
            continue;
        }
        // Coincidencia por frase exacta normalizada.
        if desc_norm.contains(&p) {
            if let Some(sentence) = find_sentence_with(description, &[phrase]) {
                return Some((sentence, phrase));
            }
        }
    }
    None
}

/// Extrae notas de residencia / zona horaria del aviso.
pub fn extract_scope_notes(description: &str) -> Option<String> {
    let mut notes: Vec<String> = Vec::new();
    for line in description.split(['\n', '\r', '•', ';']) {
        for sentence in line.split(". ") {
            let s = sentence.trim().trim_start_matches(['-', '*', '·', ' ']).trim();
            if s.len() < 8 {
                continue;
            }
            let norm = normalize_text(s);
            let hit = SCOPE_MARKERS.iter().any(|m| norm.contains(&normalize_text(m)));
            if hit {
                let piece = truncate_chars(s, 170);
                if !notes.iter().any(|n| n == &piece) {
                    notes.push(piece);
                }
            }
            if notes.len() >= 2 {
                break;
            }
        }
        if notes.len() >= 2 {
            break;
        }
    }
    if notes.is_empty() {
        None
    } else {
        Some(notes.join(" · "))
    }
}

/// Clasificación heurística usando la etiqueta del portal y el cuerpo del aviso.
pub fn analyze_remote(portal_modality: Option<&str>, description: &str) -> HeuristicVerdict {
    use crate::normalize::{classify_portal_modality, PortalModality};
    let pmod = classify_portal_modality(portal_modality);
    let portal_remote = matches!(pmod, PortalModality::Remote | PortalModality::Hybrid);
    let notes = extract_scope_notes(description);

    // 1) Señal explícita de híbrido / días en oficina.
    if let Some((sentence, rule)) = first_evidence(description, HYBRID_PHRASES) {
        return HeuristicVerdict {
            modality: if portal_remote && pmod != PortalModality::Hybrid {
                VerifiedModality::FakeRemote
            } else {
                VerifiedModality::Hybrid
            },
            evidence: Some(sentence),
            notes,
            rule,
        };
    }
    if let Some(caps) = hybrid_days_regex().captures(description) {
        let m = caps.get(0).unwrap().as_str();
        let sentence = find_sentence_with(description, &[m]).unwrap_or_else(|| truncate_chars(m, 200));
        return HeuristicVerdict {
            modality: if portal_remote && pmod != PortalModality::Hybrid {
                VerifiedModality::FakeRemote
            } else {
                VerifiedModality::Hybrid
            },
            evidence: Some(sentence),
            notes,
            rule: "dias_en_oficina",
        };
    }

    // 2) Señal explícita de presencialidad.
    if let Some((sentence, rule)) = first_evidence(description, ONSITE_PHRASES) {
        return HeuristicVerdict {
            modality: if portal_remote && pmod != PortalModality::Onsite {
                VerifiedModality::FakeRemote
            } else {
                VerifiedModality::Onsite
            },
            evidence: Some(sentence),
            notes,
            rule,
        };
    }

    // 3) Señal explícita de remoto total.
    if let Some((sentence, rule)) = first_evidence(description, REMOTE_PHRASES) {
        return HeuristicVerdict {
            modality: VerifiedModality::RealRemote,
            evidence: Some(sentence),
            notes,
            rule,
        };
    }

    // 4) Sin texto concluyente: decide la etiqueta del portal.
    match pmod {
        PortalModality::Remote => HeuristicVerdict {
            modality: VerifiedModality::Unclear,
            evidence: None,
            notes,
            rule: "portal_remoto_sin_texto",
        },
        PortalModality::Hybrid => HeuristicVerdict {
            modality: VerifiedModality::Hybrid,
            evidence: None,
            notes,
            rule: "portal_hibrido",
        },
        PortalModality::Onsite => HeuristicVerdict {
            modality: VerifiedModality::Onsite,
            evidence: None,
            notes,
            rule: "portal_presencial",
        },
        PortalModality::Unknown => HeuristicVerdict {
            modality: VerifiedModality::Unclear,
            evidence: None,
            notes,
            rule: "sin_senal",
        },
    }
}

/// `true` si `evidence` es un fragmento literal del aviso (ignorando mayúsculas,
/// tildes y espacios) y tiene largo suficiente para ser evidencia real.
pub fn evidence_is_valid(evidence: &str, description: &str) -> bool {
    let e = evidence.trim().trim_matches(['"', '“', '”', '\'', '«', '»', '…']);
    let words = e.split_whitespace().count();
    if e.chars().count() < 8 || words < 2 {
        return false;
    }
    // Evidencia recortada con elipsis: validamos el fragmento sin la elipsis final.
    let probe = e.trim_end_matches('…').trim_end_matches("...").trim();
    probe.chars().count() >= 8 && literal_contains(description, probe)
}

fn non_empty(s: &str) -> Option<String> {
    let t = s.trim();
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

fn join_notes(ai_scope: Option<&str>, heur_notes: Option<&str>) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    if let Some(a) = non_empty(ai_scope.unwrap_or("")) {
        parts.push(a);
    }
    if let Some(h) = heur_notes.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if !parts.iter().any(|p| p.contains(h) || h.contains(p.as_str())) {
            parts.push(h.to_string());
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(truncate_chars(&parts.join(" · "), 400))
    }
}

/// Concilia la clasificación de la IA con las heurísticas.
///
/// Regla estricta: `real_remote` y `fake_remote` exigen evidencia literal verificable
/// en el cuerpo del aviso. Si la IA no la aporta (o no es literal), decide la heurística;
/// si tampoco hay evidencia, la oferta queda como `unclear`.
pub fn reconcile_with_ai(
    ai: &AiEvaluation,
    portal_modality: Option<&str>,
    description: &str,
) -> VerifiedOutcome {
    let heur = analyze_remote(portal_modality, description);
    let ai_evidence = non_empty(&ai.remote_evidence).filter(|e| evidence_is_valid(e, description));
    let mut warning = None;

    let mut modality = ai.verified_modality;
    let mut evidence = ai_evidence.clone();
    let mut from_ai = true;

    let ai_is_remote_claim = matches!(modality, VerifiedModality::RealRemote | VerifiedModality::FakeRemote);
    let heur_disagrees_strongly = matches!(
        (modality, heur.modality),
        (VerifiedModality::RealRemote, VerifiedModality::FakeRemote | VerifiedModality::Hybrid | VerifiedModality::Onsite)
            | (VerifiedModality::FakeRemote, VerifiedModality::RealRemote)
            | (VerifiedModality::Hybrid, VerifiedModality::RealRemote)
            | (VerifiedModality::Onsite, VerifiedModality::RealRemote)
    );

    if evidence.is_none() && ai_is_remote_claim {
        // La IA afirma remoto/falso remoto sin cita literal verificable.
        if matches!(heur.modality, VerifiedModality::RealRemote | VerifiedModality::FakeRemote)
            || heur_disagrees_strongly
        {
            modality = heur.modality;
            evidence = heur.evidence.clone();
            from_ai = false;
            warning = Some(format!(
                "La evidencia de la IA no fue verificable; se usó la heurística ({})",
                heur.rule
            ));
        } else {
            modality = VerifiedModality::Unclear;
            evidence = heur.evidence.clone();
            from_ai = false;
            warning = Some("La IA clasificó como remoto sin evidencia literal verificable".to_string());
        }
    } else if evidence.is_none() {
        // hybrid / onsite / unclear sin cita: usamos la oración heurística si existe.
        evidence = heur.evidence.clone();
        if modality == VerifiedModality::RealRemote {
            modality = VerifiedModality::Unclear;
        }
    }

    // Si la IA dijo remoto real pero la heurística tiene evidencia fuerte de presencialidad
    // y la cita de la IA es débil (no contiene una frase remota), prevalece la heurística.
    if from_ai && modality == VerifiedModality::RealRemote {
        if matches!(heur.modality, VerifiedModality::FakeRemote | VerifiedModality::Hybrid)
            && heur.evidence.is_some()
            && !matches!(ai.verified_modality, VerifiedModality::FakeRemote)
        {
            // La IA (con contexto) puede ver "reuniones presenciales ocasionales" como remoto;
            // solo desempatamos si la cita de la IA no menciona remoto/teletrabajo.
            let ev_norm = normalize_text(evidence.as_deref().unwrap_or(""));
            let mentions_remote = ["remoto", "remota", "teletrabajo", "remote", "home office", "distancia"]
                .iter()
                .any(|k| ev_norm.contains(k));
            if !mentions_remote {
                modality = if matches!(heur.modality, VerifiedModality::Hybrid) {
                    if crate::normalize::portal_looks_remote(portal_modality) {
                        VerifiedModality::FakeRemote
                    } else {
                        VerifiedModality::Hybrid
                    }
                } else {
                    heur.modality
                };
                evidence = heur.evidence.clone();
                from_ai = false;
                warning = Some(format!(
                    "La cita de la IA no respalda remoto; prevalece la heurística ({})",
                    heur.rule
                ));
            }
        }
    }

    VerifiedOutcome {
        modality,
        evidence,
        notes: join_notes(Some(&ai.remote_scope), heur.notes.as_deref()),
        from_ai,
        warning,
    }
}

/// Clasificación final cuando no hay evaluación IA (modo heurístico puro).
pub fn heuristic_outcome(portal_modality: Option<&str>, description: &str) -> VerifiedOutcome {
    let h = analyze_remote(portal_modality, description);
    VerifiedOutcome {
        modality: h.modality,
        evidence: h.evidence,
        notes: h.notes,
        from_ai: false,
        warning: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn eval(modality: VerifiedModality, evidence: &str) -> AiEvaluation {
        AiEvaluation {
            verified_modality: modality,
            remote_evidence: evidence.into(),
            remote_scope: String::new(),
            match_score: 70,
            summary: String::new(),
            pros: vec![],
            gaps: vec![],
            missing_keywords: vec![],
            draft_message: String::new(),
        }
    }

    #[test]
    fn portal_remoto_pero_texto_presencial_es_falso_remoto() {
        let desc = "Buscamos desarrollador. Disponibilidad para trabajar 100% presencial en Huechuraba. Modalidad: presencial.";
        let v = analyze_remote(Some("Remoto"), desc);
        assert_eq!(v.modality, VerifiedModality::FakeRemote);
        assert!(v.evidence.unwrap().contains("100% presencial"));
    }

    #[test]
    fn portal_remoto_pero_hibrido_es_falso_remoto() {
        let desc = "Trabajo híbrido: 3 días en oficina y 2 días remoto.";
        let v = analyze_remote(Some("Teletrabajo"), desc);
        assert_eq!(v.modality, VerifiedModality::FakeRemote);
    }

    #[test]
    fn remoto_real_con_residencia() {
        let desc = "Buscamos Backend Engineer. Trabajo 100% remoto, pero los candidatos deben residir en Chile. Zona horaria UTC-3.";
        let v = analyze_remote(Some("Remoto"), desc);
        assert_eq!(v.modality, VerifiedModality::RealRemote);
        assert!(v.evidence.unwrap().contains("100% remoto"));
        let notes = v.notes.unwrap();
        assert!(notes.contains("residir en Chile") || notes.to_lowercase().contains("utc-3"), "{notes}");
    }

    #[test]
    fn sin_senal_queda_unclear() {
        let v = analyze_remote(Some("Remoto"), "Empresa líder busca profesional proactivo.");
        assert_eq!(v.modality, VerifiedModality::Unclear);
        assert!(v.evidence.is_none());

        let v2 = analyze_remote(Some("Híbrido"), "Empresa líder busca profesional proactivo.");
        assert_eq!(v2.modality, VerifiedModality::Hybrid);

        let v3 = analyze_remote(None, "Trabajo presencial en Santiago.");
        assert_eq!(v3.modality, VerifiedModality::Onsite);
    }

    #[test]
    fn evidencia_ia_se_valida() {
        let desc = "Trabajo 100% remoto desde cualquier lugar de Chile.";
        let ai = eval(VerifiedModality::RealRemote, "100% remoto desde cualquier lugar");
        let out = reconcile_with_ai(&ai, Some("Remoto"), desc);
        assert_eq!(out.modality, VerifiedModality::RealRemote);
        assert!(out.from_ai);
        assert!(out.evidence.unwrap().contains("100% remoto"));

        // Cita inventada: se cae a la heurística (que sí encuentra 100% remoto).
        let ai2 = eval(VerifiedModality::RealRemote, "Puedes trabajar donde quieras sin restricciones");
        let out2 = reconcile_with_ai(&ai2, Some("Remoto"), desc);
        assert_eq!(out2.modality, VerifiedModality::RealRemote);
        assert!(!out2.from_ai);
        assert!(out2.warning.is_some());
        assert!(out2.evidence.unwrap().contains("100% remoto"));

        // IA dice remoto real con cita inventada y texto sin señal remota -> unclear.
        let desc_neutra = "Empresa líder busca profesional proactivo con ganas de crecer.";
        let ai3 = eval(VerifiedModality::RealRemote, "Trabajo totalmente remoto y flexible");
        let out3 = reconcile_with_ai(&ai3, Some("Remoto"), desc_neutra);
        assert_eq!(out3.modality, VerifiedModality::Unclear);
        assert!(!out3.from_ai);
    }

    #[test]
    fn ia_remoto_real_pero_cita_menciona_oficina() {
        let desc = "Deberás asistir a la oficina 2 veces por semana. Ofrecemos 100% remoto los demás días.";
        let ai = eval(VerifiedModality::RealRemote, "Deberás asistir a la oficina 2 veces por semana");
        let out = reconcile_with_ai(&ai, Some("Remoto"), desc);
        // La heurística detecta días en oficina + portal remoto -> falso remoto.
        assert_eq!(out.modality, VerifiedModality::FakeRemote);
        assert!(!out.from_ai);
    }

    #[test]
    fn ia_fake_remote_con_evidencia_valida_se_respeta() {
        let desc = "Requisitos: reuniones presenciales mensuales en Santiago. El resto del tiempo es remoto.";
        let ai = eval(VerifiedModality::FakeRemote, "reuniones presenciales mensuales en Santiago");
        let out = reconcile_with_ai(&ai, Some("Remoto"), desc);
        assert_eq!(out.modality, VerifiedModality::FakeRemote);
        assert!(out.from_ai);
        assert!(out.evidence.unwrap().contains("reuniones presenciales"));
    }
}
